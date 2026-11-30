const { generateSeed, deriveFloat, recordResult } = require('./provably-fair');
const { query, getClient } = require('../db');
const { recordSoloResult } = require('../progression');
const stakes = require('../economy/stakes');
const { allow } = require('../util/throttle');

// crash_point = max(1.00, 0.99 / (1 - h)), h uniform in [0, 1)
// → P(crash >= x) = 0.99 / x for every x >= 1: a flat 1% house edge on any
// cash-out target, ~1% instant 1.00x busts (h < 0.0101), and an uncapped tail.
// (An old `h >= 0.99 → 1.00` line cut the tail off at 99x, which made the edge
// grow with the target and made targets >= 99x impossible.)
const MAX_CRASH = 1e6;
function calcCrashPoint(h) {
  return Math.min(MAX_CRASH, Math.max(1.00, 0.99 / (1 - h)));
}

let gameState = {
  phase: 'betting',   // 'betting' | 'active' | 'crashed'
  roundId: null,
  seed: null,
  hash: null,
  crashPoint: null,
  startedAt: null,
  bets: {},           // userId -> { amount, username, cashedOut, cashoutMultiplier, pending }
};

let gameInterval = null;
let io_ref = null;

function currentMultiplier() {
  if (!gameState.startedAt) return 1.00;
  const elapsed = (Date.now() - gameState.startedAt) / 1000;
  return Math.max(1.00, Math.exp(elapsed * 0.35)); // growth rate
}

function startBettingPhase() {
  const { seed, hash } = generateSeed();
  const h = deriveFloat(seed, 0); // nonce 0 for crash (shared game)
  const crashPoint = calcCrashPoint(h);

  gameState = {
    phase: 'betting',
    roundId: require('crypto').randomUUID(),
    seed, hash, crashPoint,
    startedAt: null,
    bettingEndsAt: Date.now() + 6000,
    bets: {},
  };

  if (io_ref) {
    io_ref.to('crash').emit('crash:betting_open', {
      round_id: gameState.roundId,
      hash: gameState.hash,
    });
  }

  setTimeout(startActivePhase, 6000);
}

function startActivePhase() {
  if (gameState.phase !== 'betting') return;
  gameState.phase    = 'active';
  gameState.startedAt = Date.now();

  if (io_ref) io_ref.to('crash').emit('crash:start', {
    round_id: gameState.roundId,
    started_at: gameState.startedAt,
  });

  gameInterval = setInterval(() => {
    const mult = currentMultiplier();
    if (io_ref) io_ref.to('crash').emit('crash:tick', { multiplier: parseFloat(mult.toFixed(2)) });

    // Auto cash-outs: pay exactly at the target once the curve has passed it,
    // as long as the round's crash point is at or above the target.
    const reach = Math.min(mult, gameState.crashPoint);
    for (const [userId, bet] of Object.entries(gameState.bets)) {
      if (!bet.pending && !bet.cashedOut && bet.autoCashout && bet.autoCashout <= reach) cashOut(userId, bet.autoCashout, 'auto');
    }

    if (mult >= gameState.crashPoint) {
      clearInterval(gameInterval);
      endRound();
    }
  }, 100);
}

async function endRound() {
  const round = gameState;
  round.phase = 'crashed';
  const crashedAt = parseFloat(round.crashPoint.toFixed(2));

  if (io_ref) io_ref.to('crash').emit('crash:crash', {
    round_id:    round.roundId,
    crash_point: crashedAt,
    seed:        round.seed,
  });

  // The next round never waits on the database.
  setTimeout(startBettingPhase, 2000);

  // Uncashed bets lost — the stake was taken at bet time. A bet still pending
  // here is refunded by crash:bet itself once its deduction comes back.
  const losers = Object.entries(round.bets).filter(([, b]) => !b.pending && !b.cashedOut);
  if (losers.length) settleLosses(round, crashedAt, losers).catch((e) => console.error('[crash] settle losses:', e.message));
}

// History rows for every loser in one statement, then progression per player
// in the background, a few at a time so the pool stays free for live games.
async function settleLosses(round, crashedAt, losers) {
  const ids = losers.map(([id]) => id);
  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await stakes.close(client, ids, 'crash');
    await client.query(
      `INSERT INTO game_results (user_id, game, bet_amount, payout_amount, net, server_seed, server_hash, nonce, extra)
       SELECT u, 'crash', a, 0, -a, $3, $4, 0, $5::jsonb
       FROM unnest($1::uuid[], $2::bigint[]) AS x(u, a)`,
      [ids, losers.map(([, b]) => b.amount), round.seed, round.hash, JSON.stringify({ crash_point: crashedAt, cashed_out: false })]
    );
    await client.query('COMMIT');
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[crash] record losses:', e.message);
    await stakes.closeQuietly(ids, 'crash');
  } finally {
    if (client) client.release();
  }

  const bal = await query(`SELECT id, cc_balance FROM users WHERE id = ANY($1::uuid[])`, [ids]).catch(() => ({ rows: [] }));
  const balances = new Map(bal.rows.map((r) => [r.id, Number(r.cc_balance)]));
  const queue = losers.slice();
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [userId, bet] = next;
      let c;
      try {
        c = await getClient();
        await c.query('BEGIN');
        await recordSoloResult(c, {
          userId, game: 'crash', betAmount: bet.amount, payoutAmount: 0,
          ccBalanceAfter: balances.get(userId) ?? 0,
        });
        await c.query('COMMIT');
      } catch (e) {
        if (c) await c.query('ROLLBACK').catch(() => {});
        console.error('[crash] loss progression:', e.message);
      } finally {
        if (c) c.release();
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

// Single cash-out path for manual and auto. Marks the bet synchronously so a
// bet can never be paid twice or also be recorded as a loss.
async function cashOut(userId, mult, source) {
  const round = gameState;
  const bet = round.bets[userId];
  if (!bet || bet.pending || bet.cashedOut) return;
  const roundId = round.roundId;
  const payout = Math.floor(bet.amount * mult);
  bet.cashedOut = true;
  bet.cashoutMultiplier = mult;
  const m = parseFloat(mult.toFixed(2));

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    const credit = await client.query(
      `UPDATE users SET cc_balance = cc_balance + $1 WHERE id = $2 RETURNING cc_balance`,
      [payout, userId]
    );
    await stakes.close(client, userId, 'crash');
    await recordResult(client, {
      userId, game: 'crash', betAmount: bet.amount, payoutAmount: payout,
      seed: round.seed, hash: round.hash, nonce: 0,
      extra: { cashout_multiplier: m, crash_point: round.crashPoint, cashed_out: true, auto: source === 'auto' },
    });
    await recordSoloResult(client, {
      userId, game: 'crash', betAmount: bet.amount, payoutAmount: payout,
      ccBalanceAfter: credit.rows[0].cc_balance,
      extra: { cashout_multiplier: m },
    });
    await client.query('COMMIT');
    if (io_ref) {
      io_ref.to(`user:${userId}`).emit('crash:cashout:confirm', { round_id: roundId, multiplier: m, payout, auto: source === 'auto', cc_balance: credit.rows[0].cc_balance });
      io_ref.to('crash').emit('crash:cashout:broadcast', { username: bet.username, multiplier: m, payout });
    }
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[crash] cashout error:', e.message);
  } finally {
    if (client) client.release();
  }
}

function registerCrashHandlers(io, socket) {
  if (!io_ref) {
    io_ref = io;
    startBettingPhase();
  }

  // The crash room (10 ticks a second) is opt-in: the crash page joins it with
  // crash:sync and leaves with crash:leave, so players elsewhere on the site
  // don't receive a stream they never look at.
  const sendState = () => {
    const mine = socket.user ? gameState.bets[socket.user.userId] : null;
    const placed = mine && !mine.pending ? mine : null;
    socket.emit('crash:state', {
      phase:      gameState.phase,
      round_id:   gameState.roundId,
      hash:       gameState.hash,
      started_at: gameState.startedAt,
      multiplier: gameState.phase === 'active' ? parseFloat(currentMultiplier().toFixed(2)) : 1,
      betting_ms_left: gameState.phase === 'betting' ? Math.max(0, (gameState.bettingEndsAt || 0) - Date.now()) : 0,
      my_bet:     placed ? placed.amount : 0,
      cashed_out: placed && placed.cashedOut ? parseFloat(placed.cashoutMultiplier.toFixed(2)) : 0,
    });
  };
  socket.on('crash:sync', () => { socket.join('crash'); sendState(); });
  socket.on('crash:leave', () => socket.leave('crash'));

  socket.on('crash:bet', async ({ round_id, amount, auto_cashout } = {}) => {
    if (!socket.user) return;
    if (gameState.phase !== 'betting') return socket.emit('crash:error', { message: 'Betting window closed' });
    if (round_id !== gameState.roundId) return;

    const userId   = socket.user.userId;
    const username = socket.user.username;
    const bet      = Math.floor(Number(amount));
    if (!Number.isSafeInteger(bet) || bet < 10) return socket.emit('crash:error', { message: 'Minimum bet is 10 CC' });
    if (gameState.bets[userId]) return socket.emit('crash:error', { message: 'Already bet this round' });
    let autoCashout = null;
    if (auto_cashout !== undefined && auto_cashout !== null && auto_cashout !== '') {
      autoCashout = Math.floor(Number(auto_cashout) * 100) / 100;
      if (!Number.isFinite(autoCashout) || autoCashout < 1.01 || autoCashout > 1000) return socket.emit('crash:error', { message: 'Auto cash-out must be between 1.01× and 1000×' });
    }
    if (!allow(socket, 'crashBet', { gapMs: 250, max: 20, windowMs: 10000 })) return;

    // Reserve the seat before the first await: a double tap now gets
    // "Already bet" instead of taking a second stake that then vanished.
    const round = gameState;
    const seat = { amount: bet, username, cashedOut: false, cashoutMultiplier: null, autoCashout, pending: true };
    round.bets[userId] = seat;

    try {
      const balance = await stakes.take({ query }, userId, 'crash', { cost: bet });
      if (balance === null) {
        delete round.bets[userId];
        return socket.emit('crash:error', { message: 'Insufficient balance' });
      }
      if (round.phase === 'crashed') {
        // The DB was slower than the whole round — give it back.
        delete round.bets[userId];
        await query(`UPDATE users SET cc_balance = cc_balance + $1 WHERE id = $2`, [bet, userId]);
        await stakes.close({ query }, userId, 'crash');
        return socket.emit('crash:error', { message: 'Betting window closed — bet refunded' });
      }
      seat.pending = false;
      socket.emit('crash:bet:confirm', { round_id, amount: bet, auto_cashout: autoCashout, cc_balance: balance });
    } catch (e) {
      if (round.bets[userId] === seat && seat.pending) delete round.bets[userId];
      console.error('[crash:bet]', e.message);
      socket.emit('crash:error', { message: 'Server error' });
    }
  });

  socket.on('crash:cashout', ({ round_id } = {}) => {
    if (!socket.user) return;
    if (gameState.phase !== 'active') return;
    if (round_id !== gameState.roundId) return;
    const mult = currentMultiplier();
    if (mult >= gameState.crashPoint) return; // between the crash and the next tick — too late
    cashOut(socket.user.userId, mult, 'manual');
  });
}

module.exports = registerCrashHandlers;
