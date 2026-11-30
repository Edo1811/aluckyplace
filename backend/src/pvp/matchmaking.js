const { query, getClient } = require('../db');
const { redis } = require('../redis');
const { v4: uuidv4 } = require('uuid');
const { recordPvpResult } = require('../progression');
const stakes = require('../economy/stakes');

const router = require('express').Router();

// Wealth brackets from balance.md
function getBracket(cc) {
  if (cc <=   5000) return 1;
  if (cc <=  15000) return 2;
  if (cc <=  40000) return 3;
  if (cc <=  75000) return 4;
  if (cc <= 150000) return 5;
  return 6;
}

function capBet(amount, opponentBalance) {
  const bet = Math.floor(Number(amount));
  if (!Number.isSafeInteger(bet) || bet < 0) return 0;
  return Math.min(bet, Math.floor(opponentBalance * 0.35));
}

// In-memory match state: matchId -> matchData
const matches = new Map();
// userId -> matchId (for reconnect)
const userMatch = new Map();
// userId -> socket
const userSocket = new Map();
// queue: game+bracket -> [{ userId, username, ccBalance, socketId }]
const queues = new Map();

function queueKey(game, bracket) { return `${game}:${bracket}`; }

// A dropped connection gets this long to come back before the match is forfeited.
const GRACE_MS = 15000;
const graceTimers = new Map(); // userId -> timeout

function registerPvpHandlers(io, socket) {

  if (socket.user) {
    const { userId } = socket.user;
    userSocket.set(userId, socket);
    // Back within the grace period — the match just carries on on this socket.
    if (graceTimers.has(userId)) {
      clearTimeout(graceTimers.get(userId));
      graceTimers.delete(userId);
      console.log(`[pvp] ${socket.user.username} reconnected in time`);
    }
  }

  // ── JOIN QUEUE ──────────────────────────────────────────────────────────────
  socket.on('pvp:queue:join', async ({ game }) => {
    if (!socket.user) return;
    const { userId, username } = socket.user;
    if (userMatch.has(userId)) return socket.emit('pvp:error', { message: 'You are already in a match' });

    try {
      const userResult = await query('SELECT cc_balance FROM users WHERE id = $1', [userId]);
      if (!userResult.rows.length) return;
      // Re-check after the await: a match may have started meanwhile.
      if (userMatch.has(userId)) return socket.emit('pvp:error', { message: 'You are already in a match' });
      const ccBalance = Number(userResult.rows[0].cc_balance);
      const bracket   = getBracket(ccBalance);
      const key       = queueKey(game, bracket);

      if (!queues.has(key)) queues.set(key, []);
      const q = queues.get(key);

      // One queue at a time: a re-join (e.g. after a balance change moved
      // you to another bracket) replaces the old entry instead of adding a second.
      removeFromAllQueues(userId);
      q.push({ userId, username, ccBalance, socketId: socket.id });
      console.log(`[pvp] ${username} joined queue: ${key} — queue size: ${q.length}`);

      socket.emit('pvp:queue:joined', { game, bracket, queue_size: q.length });

      // Try to pair — guard against ever pairing a user with themselves.
      // (Defense in depth; shouldn't be reachable now that auth is
      // idempotent, but it was catastrophic when it happened, so if a
      // duplicate ever slips in, drop it instead of letting the queue stall.)
      while (q.length >= 2 && q[0].userId === q[1].userId) q.splice(1, 1);
      if (q.length >= 2) {
        const [p1, p2] = q.splice(0, 2);
        console.log(`[pvp] pairing ${p1.username} vs ${p2.username} for ${game}`);
        createMatch(io, game, p1, p2);
      }

      // Broaden fallback: if no pair after 15s, try adjacent brackets, then
      // anyone anywhere by nearest balance, retrying until matched (see
      // tryBroadMatch).
      setTimeout(() => tryBroadMatch(io, game, userId, bracket), 15000);
    } catch (e) {
      console.error('[pvp:queue:join]', e.message);
      socket.emit('pvp:error', { message: 'Server error joining queue' });
    }
  });

  // ── LEAVE QUEUE ────────────────────────────────────────────────────────────
  socket.on('pvp:queue:leave', () => {
    if (!socket.user) return;
    removeFromAllQueues(socket.user.userId);
    socket.emit('pvp:queue:left', {});
  });

  // ── BETTING PHASE ──────────────────────────────────────────────────────────
  socket.on('pvp:bet:set', ({ match_id, amount }) => {
    if (!socket.user) return;
    const match = matches.get(match_id);
    if (!match || match.phase !== 'betting') return;

    const userId = socket.user.userId;
    const isP1   = match.player1.userId === userId;
    const isP2   = match.player2.userId === userId;
    if (!isP1 && !isP2) return;

    const opponent    = isP1 ? match.player2 : match.player1;
    const capped      = capBet(amount, opponent.ccBalance);
    if (isP1) match.bet1 = capped; else match.bet2 = capped;

    broadcastBettingState(io, match);
  });

  socket.on('pvp:bet:ready', async ({ match_id }) => {
    if (!socket.user) return;
    const match = matches.get(match_id);
    if (!match || match.phase !== 'betting') return;

    const userId = socket.user.userId;
    const isP1   = match.player1.userId === userId;
    const isP2   = match.player2.userId === userId;
    if (!isP1 && !isP2) return;

    const myBet = isP1 ? match.bet1 : match.bet2;
    if (!myBet || myBet < 10) {
      socket.emit('pvp:error', { message: 'Minimum bet is 10 CC' });
      return;
    }

    if (isP1) match.ready1 = true; else match.ready2 = true;
    broadcastBettingState(io, match);

    if (match.ready1 && match.ready2) {
      clearTimeout(match.bettingTimer);
      await lockBets(io, match);
    }
  });

  // ── IN-GAME MOVE ───────────────────────────────────────────────────────────
  socket.on('pvp:move', ({ match_id, move }) => {
    if (!socket.user) return;
    const match = matches.get(match_id);
    if (!match || match.phase !== 'active') return;

    const userId = socket.user.userId;
    const isP1   = match.player1.userId === userId;
    const isP2   = match.player2.userId === userId;
    if (!isP1 && !isP2) return;

    // Uno is turn-based: only the current player may move, and their move resolves
    // immediately (waiting for the other player meant every turn took the full 10s).
    if (match.game === 'uno') {
      if (match.state.currentPlayer !== userId) return;
      if (isP1) match.move1 = move; else match.move2 = move;
      clearTimeout(match.turnTimer);
      return resolveMove(io, match);
    }

    if (match.game === 'duels') {
      // one locked move per round, and it has to be legal right now
      if ((isP1 ? match.move1 : match.move2) !== null) return;
      if (!duelMoveOk(match, userId, move)) return socket.emit('pvp:error', { message: 'You can\'t do that this round' });
    }

    if (isP1) match.move1 = move; else match.move2 = move;

    // Notify opponent that the player has moved (without revealing the move)
    const opponentId = isP1 ? match.player2.userId : match.player1.userId;
    const oppSocket  = userSocket.get(opponentId);
    if (oppSocket) oppSocket.emit('pvp:opponent_moved', { match_id });

    // If both moved, resolve
    if (match.move1 !== null && match.move2 !== null) {
      clearTimeout(match.turnTimer);
      resolveMove(io, match);
    }
  });

  // ── DISCONNECT ─────────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    if (!socket.user) return;
    const { userId } = socket.user;
    // An older tab closing must not take the live socket (or the match) with it.
    if (userSocket.get(userId) !== socket) return;
    const other = [...io.sockets.sockets.values()].find((s) => s !== socket && s.connected && s.user && s.user.userId === userId);
    if (other) { userSocket.set(userId, other); return; }

    userSocket.delete(userId);
    removeFromAllQueues(userId);

    const matchId = userMatch.get(userId);
    if (!matchId || !matches.has(matchId)) return;

    // Network blip? Give them GRACE_MS to reconnect before anyone loses anything.
    clearTimeout(graceTimers.get(userId));
    graceTimers.set(userId, setTimeout(() => {
      graceTimers.delete(userId);
      if (userSocket.has(userId)) return; // came back
      forfeit(io, userId, matchId);
    }, GRACE_MS));
  });
}

function forfeit(io, userId, matchId) {
  const match = matches.get(matchId);
  if (!match || userMatch.get(userId) !== matchId) return;

  const isP1     = match.player1.userId === userId;
  const winnerId = isP1 ? match.player2.userId : match.player1.userId;

  if (match.phase === 'betting') {
    // Both back to queue
    endMatch(match, null, 'opponent_left_betting');
    const p1s = userSocket.get(match.player1.userId);
    const p2s = userSocket.get(match.player2.userId);
    if (p1s) p1s.emit('pvp:opponent_left', { match_id: matchId, phase: 'betting' });
    if (p2s) p2s.emit('pvp:opponent_left', { match_id: matchId, phase: 'betting' });
  } else if (match.phase === 'active') {
    autoWin(io, match, winnerId);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function createMatch(io, game, p1, p2) {
  if (p1.userId === p2.userId) return console.warn(`[pvp] refused to pair ${p1.username} with themselves`);
  const matchId = uuidv4();
  const match = {
    matchId, game,
    player1: p1, player2: p2,
    bet1: 0, bet2: 0,
    ready1: false, ready2: false,
    phase: 'betting',
    state: {},   // game-specific state
    move1: null, move2: null,
    bettingTimer: null, turnTimer: null,
  };
  matches.set(matchId, match);
  userMatch.set(p1.userId, matchId);
  userMatch.set(p2.userId, matchId);

  const s1 = userSocket.get(p1.userId);
  const s2 = userSocket.get(p2.userId);

  if (s1) s1.emit('pvp:matched', { match_id: matchId, opponent: { username: p2.username, cc_balance: p2.ccBalance } });
  if (s2) s2.emit('pvp:matched', { match_id: matchId, opponent: { username: p1.username, cc_balance: p1.ccBalance } });

  // 30s betting timer
  match.bettingTimer = setTimeout(() => {
    if (matches.get(matchId)?.phase === 'betting') {
      endMatch(match, null, 'timeout');
      if (s1) s1.emit('pvp:timeout', { match_id: matchId });
      if (s2) s2.emit('pvp:timeout', { match_id: matchId });
    }
  }, 30000);
}

// ── Friendly (guild) match ──────────────────────────────────────────────────
// Bets are pre-agreed and fixed, both clients are already sitting on a
// (queue-less) matchmaking screen listening, so we skip the betting
// negotiation entirely and lock immediately. Because bets never pass through
// pvp:bet:set, the 35% cap is bypassed by construction — exactly what a
// guild friendly is meant to allow.
function launchFriendlyMatch(io, game, p1, p2, bet) {
  const matchId = uuidv4();
  const match = {
    matchId, game,
    player1: p1, player2: p2,
    bet1: bet, bet2: bet,
    ready1: true, ready2: true,
    phase: 'betting',
    friendly: true,
    state: {},
    move1: null, move2: null,
    bettingTimer: null, turnTimer: null,
  };
  matches.set(matchId, match);
  userMatch.set(p1.userId, matchId);
  userMatch.set(p2.userId, matchId);

  const s1 = userSocket.get(p1.userId);
  const s2 = userSocket.get(p2.userId);
  if (s1) s1.emit('pvp:matched', { match_id: matchId, opponent: { username: p2.username, cc_balance: p2.ccBalance }, friendly: true });
  if (s2) s2.emit('pvp:matched', { match_id: matchId, opponent: { username: p1.username, cc_balance: p1.ccBalance }, friendly: true });

  lockBets(io, match); // deduct both → pvp:both_ready → startGame → pvp:start
}

// True if the user is currently in a live match (used to block friendly challenges).
function isBusy(userId) {
  return userMatch.has(userId);
}

function broadcastBettingState(io, match) {
  const { matchId, player1, player2, bet1, bet2, ready1, ready2 } = match;
  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  if (s1) s1.emit('pvp:bet:update', { match_id: matchId, your_bet: bet1, opp_bet: bet2, opp_ready: ready2 });
  if (s2) s2.emit('pvp:bet:update', { match_id: matchId, your_bet: bet2, opp_bet: bet1, opp_ready: ready1 });
}

async function lockBets(io, match) {
  const { matchId, player1, player2, bet1, bet2, game } = match;
  const pot = bet1 + bet2;
  match.phase = 'deducting';

  // Deduct both bets atomically, and record both as open stakes so a restart
  // mid-match refunds them instead of losing the pot.
  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    const d1 = await stakes.take(client, player1.userId, 'pvp', { cost: bet1 });
    if (d1 === null) { await client.query('ROLLBACK'); return abortMatch(io, match, 'p1_insufficient'); }
    const d2 = await stakes.take(client, player2.userId, 'pvp', { cost: bet2 });
    if (d2 === null) {
      // The rollback also undoes p1's deduction — there's nothing to refund by
      // hand. (The old code refunded p1 again here, which printed bet1 CC.)
      await client.query('ROLLBACK');
      return abortMatch(io, match, 'p2_insufficient');
    }
    await client.query('COMMIT');
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[pvp:lockBets]', e.message);
    return abortMatch(io, match, 'error');
  } finally {
    if (client) client.release();
  }

  match.phase = 'active';
  match.pot   = pot;

  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);

  // Emit both_ready then start
  if (s1) s1.emit('pvp:both_ready', { match_id: matchId, pot });
  if (s2) s2.emit('pvp:both_ready', { match_id: matchId, pot });

  setTimeout(() => startGame(io, match), 1500);
}

function startGame(io, match) {
  const { matchId, game, player1, player2, bet1, bet2 } = match;
  const { generateSeed } = require('../games/provably-fair');
  const { seed, hash } = generateSeed();
  match.seed = seed; match.hash = hash;
  match.move1 = null; match.move2 = null;

  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);

  // Game-specific init
  if (game === 'coinflip') {
    match.state.p1role = Math.random() < 0.5 ? 'heads' : 'tails';
    match.state.p2role = match.state.p1role === 'heads' ? 'tails' : 'heads';
    if (s1) s1.emit('pvp:start', { match_id: matchId, game, your_role: match.state.p1role, pot: match.pot, hash });
    if (s2) s2.emit('pvp:start', { match_id: matchId, game, your_role: match.state.p2role, pot: match.pot, hash });
    // Auto-resolve coinflip
    setTimeout(() => resolveCoinflip(io, match), 4500);
    return;
  }

  if (game === 'higherlow') {
    const { deriveFloat } = require('../games/provably-fair');
    match.state.n1 = Math.floor(deriveFloat(seed, 1) * 100) + 1;
    match.state.n2 = Math.floor(deriveFloat(seed, 2) * 100) + 1;
    if (s1) s1.emit('pvp:start', { match_id: matchId, game, pot: match.pot, hash });
    if (s2) s2.emit('pvp:start', { match_id: matchId, game, pot: match.pot, hash });
    setTimeout(() => resolveHigherLow(io, match), 3000);
    return;
  }

  if (game === 'rps') {
    match.state.scores   = { [player1.userId]: 0, [player2.userId]: 0 };
    match.state.round    = 1;
  } else if (game === 'duels') {
    match.state.hp       = { [player1.userId]: DUEL_HP, [player2.userId]: DUEL_HP };
    match.state.charge   = { [player1.userId]: 0, [player2.userId]: 0 };
    match.state.defends  = { [player1.userId]: 0, [player2.userId]: 0 }; // defends in a row
    match.state.round    = 1;
  } else if (game === 'uno') {
    initUno(match);
  }

  if (s1) s1.emit('pvp:start', { match_id: matchId, game, pot: match.pot, hash, state: getPlayerState(match, player1.userId) });
  if (s2) s2.emit('pvp:start', { match_id: matchId, game, pot: match.pot, hash, state: getPlayerState(match, player2.userId) });

  startTurnTimer(io, match);
}

function startTurnTimer(io, match) {
  const timeout = match.game === 'rps' ? 5000 : match.game === 'duels' ? DUEL_TURN_MS : 10000;
  match.turnTimer = setTimeout(() => {
    if (match.phase !== 'active') return;
    // Auto-move for players who haven't moved
    if (match.game === 'duels') {
      if (match.move1 === null) match.move1 = duelAutoMove(match, match.player1.userId);
      if (match.move2 === null) match.move2 = duelAutoMove(match, match.player2.userId);
      return resolveMove(io, match);
    }
    if (match.move1 === null) match.move1 = getAutoMove(match.game);
    if (match.move2 === null) match.move2 = getAutoMove(match.game);
    resolveMove(io, match);
  }, timeout);
}

function getAutoMove(game) {
  if (game === 'rps')   return 'rock';
  if (game === 'duels') return 'defend';
  if (game === 'uno')   return 'draw';
  return null;
}

function resolveMove(io, match) {
  const { game } = match;
  if (game === 'rps')   return resolveRps(io, match);
  if (game === 'duels') return resolveDuels(io, match);
  if (game === 'uno')   return resolveUno(io, match);
}

// ── Coinflip ──────────────────────────────────────────────────────────────────
function resolveCoinflip(io, match) {
  const { matchId, player1, player2, seed } = match;
  const { deriveFloat } = require('../games/provably-fair');
  const flip  = deriveFloat(seed, 1) < 0.5 ? 'heads' : 'tails';
  const winnerId = match.state.p1role === flip ? player1.userId : player2.userId;

  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  if (s1) s1.emit('pvp:round_result', { match_id: matchId, flip, your_role: match.state.p1role });
  if (s2) s2.emit('pvp:round_result', { match_id: matchId, flip, your_role: match.state.p2role });

  setTimeout(() => awardWinner(io, match, winnerId), 1500);
}

// ── Higher or Lower ───────────────────────────────────────────────────────────
function resolveHigherLow(io, match) {
  const { matchId, player1, player2, state } = match;
  let { n1, n2 } = state;

  if (n1 === n2) {
    // Redraw
    const { deriveFloat } = require('../games/provably-fair');
    const salt = Date.now();
    n1 = Math.floor(deriveFloat(match.seed, salt)     * 100) + 1;
    n2 = Math.floor(deriveFloat(match.seed, salt + 1) * 100) + 1;
    match.state.n1 = n1; match.state.n2 = n2;
    const s1 = userSocket.get(player1.userId);
    const s2 = userSocket.get(player2.userId);
    if (s1) s1.emit('pvp:round_result', { match_id: matchId, tie: true });
    if (s2) s2.emit('pvp:round_result', { match_id: matchId, tie: true });
    return setTimeout(() => resolveHigherLow(io, match), 2000);
  }

  const winnerId = n1 > n2 ? player1.userId : player2.userId;
  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  if (s1) s1.emit('pvp:round_result', { match_id: matchId, your_number: n1, opp_number: n2 });
  if (s2) s2.emit('pvp:round_result', { match_id: matchId, your_number: n2, opp_number: n1 });

  setTimeout(() => awardWinner(io, match, winnerId), 1500);
}

// ── RPS ───────────────────────────────────────────────────────────────────────
const RPS_BEATS = { rock: 'scissors', scissors: 'paper', paper: 'rock' };

function resolveRps(io, match) {
  const { matchId, player1, player2, move1, move2, state } = match;
  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);

  let roundWinner = null;
  if (move1 === move2) {
    // Tie — replay
    if (s1) s1.emit('pvp:round_result', { match_id: matchId, your_move: move1, opp_move: move2, result: 'tie', scores: state.scores, round: state.round });
    if (s2) s2.emit('pvp:round_result', { match_id: matchId, your_move: move2, opp_move: move1, result: 'tie', scores: state.scores, round: state.round });
  } else {
    roundWinner = RPS_BEATS[move1] === move2 ? player1.userId : player2.userId;
    state.scores[roundWinner]++;
    if (s1) s1.emit('pvp:round_result', { match_id: matchId, your_move: move1, opp_move: move2, result: roundWinner === player1.userId ? 'win' : 'loss', scores: state.scores, round: state.round });
    if (s2) s2.emit('pvp:round_result', { match_id: matchId, your_move: move2, opp_move: move1, result: roundWinner === player2.userId ? 'win' : 'loss', scores: state.scores, round: state.round });
    state.round++;
  }

  // Check match winner (first to 2)
  const p1score = state.scores[player1.userId];
  const p2score = state.scores[player2.userId];
  if (p1score >= 2 || p2score >= 2) {
    const winnerId = p1score >= 2 ? player1.userId : player2.userId;
    return setTimeout(() => awardWinner(io, match, winnerId), 1500);
  }

  // Next round
  match.move1 = null; match.move2 = null;
  startTurnTimer(io, match);
}

// ── Duels ─────────────────────────────────────────────────────────────────────
// 007 rules. Charge loads your one shot (max 1). Attack spends it: it hits a
// player who is charging, is blocked by Defend, and two attacks cancel out.
// Defend at most 2 rounds in a row so nobody can stall forever.
const DUEL_HP = 3;
const DUEL_TURN_MS = 7000;
const DUEL_MAX_DEFENDS = 2;
const DUEL_SUDDEN_ROUND = 20;  // from here on both players are down to 1 life
const DUEL_HARD_CAP = 60;      // practically unreachable; decided by the seed

function duelMoveOk(match, userId, move) {
  const st = match.state;
  if (move === 'attack') return st.charge[userId] >= 1;
  if (move === 'charge') return st.charge[userId] < 1;
  if (move === 'defend') return st.defends[userId] < DUEL_MAX_DEFENDS;
  return false;
}
function duelAutoMove(match, userId) {
  if (duelMoveOk(match, userId, 'defend')) return 'defend';
  if (duelMoveOk(match, userId, 'charge')) return 'charge';
  return 'attack';
}

function resolveDuels(io, match) {
  const { matchId, player1, player2, move1, move2, state } = match;
  const p1 = player1.userId, p2 = player2.userId;
  // damage taken: you only get hit while charging into an attack
  const dmg1 = move2 === 'attack' && move1 === 'charge' ? 1 : 0;
  const dmg2 = move1 === 'attack' && move2 === 'charge' ? 1 : 0;
  const clash = move1 === 'attack' && move2 === 'attack';
  const blocked1 = move2 === 'attack' && move1 === 'defend'; // p1 blocked p2's shot
  const blocked2 = move1 === 'attack' && move2 === 'defend';

  state.hp[p1] -= dmg1;
  state.hp[p2] -= dmg2;
  for (const [id, mv] of [[p1, move1], [p2, move2]]) {
    if (mv === 'charge') state.charge[id] = 1;
    if (mv === 'attack') state.charge[id] = 0;
    state.defends[id] = mv === 'defend' ? state.defends[id] + 1 : 0;
  }

  const round = state.round;
  state.round++;
  // sudden death kicks in for the next round
  let sudden = false;
  if (state.round === DUEL_SUDDEN_ROUND && state.hp[p1] > 0 && state.hp[p2] > 0) {
    state.hp[p1] = Math.min(state.hp[p1], 1); state.hp[p2] = Math.min(state.hp[p2], 1); sudden = true;
  }

  const hit = { [p1]: dmg1 > 0, [p2]: dmg2 > 0 };
  const view = (me, opp, myMove, oppMove, blocked, oppBlocked) => ({
    match_id: matchId, round, your_move: myMove, opp_move: oppMove,
    your_hp: state.hp[me], opp_hp: state.hp[opp],
    your_charge: state.charge[me], opp_charge: state.charge[opp],
    your_defends: state.defends[me], opp_defends: state.defends[opp],
    clash, you_blocked: blocked, opp_blocked: oppBlocked, you_hit: hit[me], opp_hit: hit[opp], sudden_death: sudden,
    next_round: state.round, turn_ms: DUEL_TURN_MS,
  });
  const s1 = userSocket.get(p1);
  const s2 = userSocket.get(p2);
  if (s1) s1.emit('pvp:round_result', view(p1, p2, move1, move2, blocked1, blocked2));
  if (s2) s2.emit('pvp:round_result', view(p2, p1, move2, move1, blocked2, blocked1));

  const hp1 = state.hp[p1], hp2 = state.hp[p2];
  if (hp1 <= 0 || hp2 <= 0) {
    const winnerId = hp2 <= 0 ? p1 : p2; // both can't drop on the same round under these rules
    return setTimeout(() => awardWinner(io, match, winnerId), 1500);
  }
  if (state.round > DUEL_HARD_CAP) {
    const { deriveFloat } = require('../games/provably-fair');
    return setTimeout(() => awardWinner(io, match, deriveFloat(match.seed, DUEL_HARD_CAP) < 0.5 ? p1 : p2), 1500);
  }

  match.move1 = null; match.move2 = null;
  // give the clients time to play the round's animation before the clock starts
  setTimeout(() => { if (match.phase === 'active') startTurnTimer(io, match); }, 1400);
}

// ── Uno ───────────────────────────────────────────────────────────────────────
function buildUnoDeck() {
  const colors  = ['red','blue','green','yellow'];
  const numbers = ['0','1','2','3','4','5','6','7','8','9'];
  const specials = ['skip','reverse','+2'];
  const deck = [];
  for (const c of colors) {
    for (const n of numbers) deck.push({ color: c, value: n });
    for (const s of specials) { deck.push({ color: c, value: s }); deck.push({ color: c, value: s }); }
  }
  for (let i = 0; i < 4; i++) { deck.push({ color: 'wild', value: 'wild' }); deck.push({ color: 'wild', value: 'wild+4' }); }
  return deck;
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function initUno(match) {
  const deck = shuffleArray(buildUnoDeck());
  const { player1, player2 } = match;
  match.state = {
    deck,
    hands: {
      [player1.userId]: deck.splice(0, 5),
      [player2.userId]: deck.splice(0, 5),
    },
    discard: [deck.splice(0, 1)[0]],
    currentColor: null,
    currentPlayer: player1.userId,
    unoFlag: {},   // userId -> true if they called uno
    round: 1,
  };
  match.state.currentColor = match.state.discard[0].color;
}

function canPlay(card, topCard, currentColor) {
  if (card.color === 'wild') return true;
  if (card.color === currentColor) return true;
  if (card.value === topCard.value) return true;
  return false;
}

function getPlayerState(match, userId) {
  if (match.game === 'duels') {
    return { hp: DUEL_HP, turn_ms: DUEL_TURN_MS, max_defends: DUEL_MAX_DEFENDS, sudden_round: DUEL_SUDDEN_ROUND };
  }
  if (match.game !== 'uno') return {};
  const { state, player1, player2 } = match;
  const oppId = player1.userId === userId ? player2.userId : player1.userId;
  return {
    hand:          state.hands[userId],
    opp_hand_size: state.hands[oppId]?.length,
    top_card:      state.discard[state.discard.length - 1],
    current_color: state.currentColor,
    your_turn:     state.currentPlayer === userId,
  };
}

function resolveUno(io, match) {
  const { matchId, player1, player2, state, move1, move2 } = match;
  const currId = state.currentPlayer;
  const move   = currId === player1.userId ? move1 : move2;
  const oppId  = currId === player1.userId ? player2.userId : player1.userId;
  const cs     = userSocket.get(currId);
  const os     = userSocket.get(oppId);
  const hand   = state.hands[currId];

  if (move === 'draw' || !move) {
    // Draw a card
    if (state.deck.length === 0) state.deck = shuffleArray(state.discard.splice(0, state.discard.length - 1));
    const drawn = state.deck.splice(0, 1)[0];
    hand.push(drawn);
    if (canPlay(drawn, state.discard[state.discard.length-1], state.currentColor)) {
      // Play it
      hand.pop();
      state.discard.push(drawn);
      applyCard(match, currId, drawn);
      if (drawn.color === 'wild') state.currentColor = mostCommonColor(hand);
    } else {
      state.currentPlayer = oppId;
    }
  } else {
    // move is a card index, or "index:color" for wild cards
    const [idxPart, chosen] = String(move).split(':');
    const cardIdx = parseInt(idxPart);
    if (isNaN(cardIdx) || !hand[cardIdx]) { state.currentPlayer = oppId; }
    else {
      const card = hand[cardIdx];
      if (!canPlay(card, state.discard[state.discard.length-1], state.currentColor)) { state.currentPlayer = oppId; }
      else {
        hand.splice(cardIdx, 1);
        state.discard.push(card);
        applyCard(match, currId, card);
        if (card.color === 'wild') {
          state.currentColor = ['red','blue','green','yellow'].includes(chosen) ? chosen : 'red';
        }
      }
    }
  }

  // Check win
  if (state.hands[currId].length === 0) {
    const s1 = userSocket.get(player1.userId);
    const s2 = userSocket.get(player2.userId);
    if (s1) s1.emit('pvp:round_result', { match_id: matchId, state: getPlayerState(match, player1.userId) });
    if (s2) s2.emit('pvp:round_result', { match_id: matchId, state: getPlayerState(match, player2.userId) });
    return setTimeout(() => awardWinner(io, match, currId), 1000);
  }

  // Emit updated state
  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  if (s1) s1.emit('pvp:round_result', { match_id: matchId, state: getPlayerState(match, player1.userId) });
  if (s2) s2.emit('pvp:round_result', { match_id: matchId, state: getPlayerState(match, player2.userId) });

  match.move1 = null; match.move2 = null;
  startTurnTimer(io, match);
}

function mostCommonColor(hand) {
  const n = { red: 0, blue: 0, green: 0, yellow: 0 };
  hand.forEach((c) => { if (n[c.color] !== undefined) n[c.color]++; });
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0];
}

function applyCard(match, playerId, card) {
  const { state, player1, player2 } = match;
  const oppId = player1.userId === playerId ? player2.userId : player1.userId;
  if (card.color !== 'wild') state.currentColor = card.color;

  if (card.value === 'skip' || card.value === 'reverse') {
    state.currentPlayer = playerId; // stay on same player (2-player reverse = skip)
  } else if (card.value === '+2') {
    // Opponent draws 2
    for (let i = 0; i < 2; i++) {
      if (!state.deck.length) state.deck = shuffleArray(state.discard.splice(0, state.discard.length - 1));
      state.hands[oppId].push(state.deck.splice(0, 1)[0]);
    }
    state.currentPlayer = playerId;
  } else if (card.value === 'wild') {
    state.currentPlayer = oppId;
    // Color chosen client-side via move format "wild:red"
  } else if (card.value === 'wild+4') {
    for (let i = 0; i < 4; i++) {
      if (!state.deck.length) state.deck = shuffleArray(state.discard.splice(0, state.discard.length - 1));
      state.hands[oppId].push(state.deck.splice(0, 1)[0]);
    }
    state.currentPlayer = playerId;
  } else {
    state.currentPlayer = oppId;
  }
}

// ── Award winner ──────────────────────────────────────────────────────────────
// Pay the pot and close both open stakes in one transaction.
async function payPot(p1, p2, pot, winnerId) {
  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await client.query(`UPDATE users SET cc_balance = cc_balance + $1 WHERE id = $2`, [pot, winnerId]);
    await stakes.close(client, [p1, p2], 'pvp');
    await client.query('COMMIT');
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[pvp] pay pot:', e.message);
  } finally {
    if (client) client.release();
  }
}

async function awardWinner(io, match, winnerId) {
  if (match.phase === 'ended') return;
  match.phase = 'ended';

  const { matchId, player1, player2, pot, seed, hash, game, bet1, bet2 } = match;
  const loserId = player1.userId === winnerId ? player2.userId : player1.userId;

  await payPot(player1.userId, player2.userId, pot, winnerId);

  // Persist match history + progression (architecture invariant — pvp_matches
  // was never being written before this).
  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO pvp_matches (game, player1_id, player2_id, bet_p1, bet_p2, pot, winner_id, server_seed, server_hash, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())`,
      [game, player1.userId, player2.userId, bet1, bet2, pot, winnerId, seed, hash]
    );
    await recordPvpResult(client, match, winnerId, loserId);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[pvp] record match/progression:', e.message);
  } finally {
    client.release();
  }

  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  const winnerIsP1 = player1.userId === winnerId;
  if (s1) s1.emit('pvp:result', { match_id: matchId, winner_id: winnerId, pot, seed, you_won: winnerIsP1 });
  if (s2) s2.emit('pvp:result', { match_id: matchId, winner_id: winnerId, pot, seed, you_won: !winnerIsP1 });

  endMatch(match, winnerId, 'completed');
}

async function autoWin(io, match, winnerId) {
  if (match.phase === 'ended') return;
  const { matchId } = match;
  match.phase = 'ended';

  const { player1, player2, pot, game, bet1, bet2, seed, hash } = match;
  if (pot) await payPot(player1.userId, player2.userId, pot, winnerId);

  // Only a real match (bets locked, game started) is worth recording —
  // disconnects during the betting/queue phase never reached that point.
  if (pot && seed) {
    const loserId = player1.userId === winnerId ? player2.userId : player1.userId;
    const client = await getClient();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO pvp_matches (game, player1_id, player2_id, bet_p1, bet_p2, pot, winner_id, server_seed, server_hash, extra, completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
        [game, player1.userId, player2.userId, bet1, bet2, pot, winnerId, seed, hash, JSON.stringify({ auto_win: true })]
      );
      await recordPvpResult(client, match, winnerId, loserId);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[pvp] record auto-win match/progression:', e.message);
    } finally {
      client.release();
    }
  }

  const ws = userSocket.get(winnerId);
  if (ws) ws.emit('pvp:auto_win', { match_id: matchId, pot: pot || 0, reason: 'opponent_disconnected' });
  endMatch(match, winnerId, 'auto_win');
}

function abortMatch(io, match, reason) {
  const { matchId, player1, player2 } = match;
  const s1 = userSocket.get(player1.userId);
  const s2 = userSocket.get(player2.userId);
  if (s1) s1.emit('pvp:abort', { match_id: matchId, reason });
  if (s2) s2.emit('pvp:abort', { match_id: matchId, reason });
  endMatch(match, null, reason);
}

function endMatch(match, winnerId, reason) {
  clearTimeout(match.bettingTimer);
  clearTimeout(match.turnTimer);
  matches.delete(match.matchId);
  userMatch.delete(match.player1.userId);
  userMatch.delete(match.player2.userId);
}

function removeFromAllQueues(userId) {
  for (const [key, q] of queues.entries()) {
    const idx = q.findIndex(p => p.userId === userId);
    if (idx !== -1) q.splice(idx, 1);
  }
}

function tryBroadMatch(io, game, userId, bracket) {
  // Stop here if this player has already left the queue (or got matched)
  // by some other path — this is also what naturally ends the 5s retry
  // chain in step 3 below once the player leaves/disconnects.
  const key = queueKey(game, bracket);
  const q   = queues.get(key) || [];
  if (!q.find(p => p.userId === userId)) return;

  // 1) Adjacent brackets first — keeps matches fair when there's enough
  // population to support it.
  for (const b of [bracket - 1, bracket + 1]) {
    if (b < 1 || b > 6) continue;
    const adjKey = queueKey(game, b);
    const adjQ   = queues.get(adjKey) || [];
    if (adjQ.length > 0) {
      const myIdx = q.findIndex(p => p.userId === userId);
      if (myIdx === -1) return;
      const me   = q.splice(myIdx, 1)[0];
      const them = adjQ.splice(0, 1)[0];
      console.log(`[pvp] broad-matched ${me.username} vs ${them.username} (adjacent bracket) for ${game}`);
      createMatch(io, game, me, them);
      return;
    }
  }

  // 2) Nobody adjacent — pair instantly with whoever, anywhere, has the
  // closest CC balance. No extra delay; treated like a same-bracket match.
  if (tryGlobalMatch(io, game, userId)) return;

  // 3) Still nobody queued for this game at all — keep checking every 5s
  // until someone else queues up. If this player leaves the queue or
  // disconnects, removeFromAllQueues() takes them out of `queues`, so the
  // check at the top of the next tick stops this chain on its own.
  setTimeout(() => tryBroadMatch(io, game, userId, bracket), 5000);
}

function tryGlobalMatch(io, game, userId) {
  let me = null, myBracket = null, myIdx = -1;
  for (let b = 1; b <= 6; b++) {
    const q = queues.get(queueKey(game, b)) || [];
    const idx = q.findIndex(p => p.userId === userId);
    if (idx !== -1) { me = q[idx]; myBracket = b; myIdx = idx; break; }
  }
  if (!me) return false; // already left the queue, or already matched

  let bestBracket = null, bestIdx = -1, bestDiff = Infinity;
  for (let b = 1; b <= 6; b++) {
    const q = queues.get(queueKey(game, b)) || [];
    for (let i = 0; i < q.length; i++) {
      if (b === myBracket && i === myIdx) continue; // skip self
      const diff = Math.abs(q[i].ccBalance - me.ccBalance);
      if (diff < bestDiff) { bestDiff = diff; bestBracket = b; bestIdx = i; }
    }
  }
  if (bestBracket === null) return false;

  queues.get(queueKey(game, myBracket)).splice(myIdx, 1);
  const them = queues.get(queueKey(game, bestBracket)).splice(bestIdx, 1)[0];
  console.log(`[pvp] broad-matched ${me.username} vs ${them.username} (nearest balance, global) for ${game}`);
  createMatch(io, game, me, them);
  return true;
}

module.exports = registerPvpHandlers;
module.exports.userSocket = userSocket;  // ADD THIS
module.exports.router = router;
module.exports.getBracket = getBracket;
module.exports.capBet = capBet;
module.exports.launchFriendlyMatch = launchFriendlyMatch;
module.exports.isBusy = isBusy;
