const { generateSeed, deriveFloats, nextNonce, recordResult } = require('./provably-fair');
const { getClient, query } = require('../db');
const { recordSoloResult } = require('../progression');
const stakes = require('../economy/stakes');
const { allow } = require('../util/throttle');

// Active games: userId -> gameState
const activeGames = new Map();
// Users whose deal is in flight — a second Deal tap is ignored instead of taking a second stake.
const dealing = new Set();

// ── Deck helpers ──────────────────────────────────────────────────────────────
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const SUITS = ['♠','♥','♦','♣'];

function buildDeck() {
  const deck = [];
  for (const suit of SUITS)
    for (const rank of RANKS)
      deck.push({ rank, suit });
  return deck;
}

function buildShoe(decks = 6) {
  const shoe = [];
  for (let i = 0; i < decks; i++) shoe.push(...buildDeck());
  return shoe;
}

function cardValue(rank) {
  if (['J','Q','K'].includes(rank)) return 10;
  if (rank === 'A') return 11;
  return parseInt(rank);
}

function handTotal(hand) {
  let total = 0, aces = 0;
  for (const card of hand) {
    total += cardValue(card.rank);
    if (card.rank === 'A') aces++;
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

function isSoft(hand) {
  let total = 0, aces = 0;
  for (const c of hand) { total += cardValue(c.rank); if (c.rank === 'A') aces++; }
  return aces > 0 && total <= 21 && total - 10 >= 1;
}

function shuffleWithSeed(shoe, floats) {
  const arr = [...shoe];
  // Fisher-Yates with provably fair floats (cycle through floats)
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(floats[i % floats.length] * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function dealerShouldHit(hand) {
  const total = handTotal(hand);
  if (total < 17) return true;
  if (total === 17 && isSoft(hand)) return true; // stands on soft 17
  return false;
}

// ── Side bets ─────────────────────────────────────────────────────────────────
// Paid on the opening cards, settled at the deal. Multipliers are "to 1".
const RED = new Set(['♥', '♦']);
const PAIR_PAYS = { perfect: 25, colored: 12, mixed: 6 };
const T3_PAYS   = { suited_trips: 100, straight_flush: 40, trips: 30, straight: 10, flush: 5 };

function perfectPairs(hand) {
  const [a, b] = hand;
  if (a.rank !== b.rank) return null;
  if (a.suit === b.suit) return 'perfect';
  if (RED.has(a.suit) === RED.has(b.suit)) return 'colored';
  return 'mixed';
}

function twentyOnePlusThree(cards) {
  const flush = cards.every((c) => c.suit === cards[0].suit);
  const trips = cards.every((c) => c.rank === cards[0].rank);
  const idx = cards.map((c) => RANKS.indexOf(c.rank)).sort((x, y) => x - y);
  const straight = new Set(idx).size === 3 && (idx[2] - idx[0] === 2 || (idx[0] === 0 && idx[1] === 11 && idx[2] === 12)); // Q-K-A
  if (trips && flush) return 'suited_trips';
  if (straight && flush) return 'straight_flush';
  if (trips) return 'trips';
  if (straight) return 'straight';
  if (flush) return 'flush';
  return null;
}

/** Side bet amounts from the client: 0 = off, otherwise 10 CC up to the main bet. */
function cleanSide(v, bet) {
  const n = Math.floor(Number(v) || 0);
  if (n <= 0) return 0;
  return Math.max(10, Math.min(n, bet));
}

function settleSides(side, playerHand, dealerUp) {
  const out = [];
  if (side.pp) {
    const hit = perfectPairs(playerHand);
    out.push({ key: 'pp', name: 'Perfect Pairs', bet: side.pp, hit, payout: hit ? side.pp * (PAIR_PAYS[hit] + 1) : 0 });
  }
  if (side.t3) {
    const hit = twentyOnePlusThree([playerHand[0], playerHand[1], dealerUp]);
    out.push({ key: 't3', name: '21+3', bet: side.t3, hit, payout: hit ? side.t3 * (T3_PAYS[hit] + 1) : 0 });
  }
  return out;
}

function sanitizeHand(hand, hideSecond = false) {
  if (!hideSecond) return hand;
  return [hand[0], { rank: '?', suit: '?' }];
}

// ── Register handlers ─────────────────────────────────────────────────────────
function registerBlackjackHandlers(io, socket) {

  socket.on('blackjack:deal', async ({ bet, side } = {}) => {
    if (!socket.user) return;
    const userId = socket.user.userId;
    bet = Math.floor(Number(bet));
    if (!Number.isSafeInteger(bet) || bet < 10) return socket.emit('blackjack:error', { message: 'Minimum bet is 10 CC' });
    if (dealing.has(userId)) return;
    if (activeGames.has(userId)) {
      // Unfinished hand from before a page leave — resume it.
      const g = activeGames.get(userId);
      socket.emit('blackjack:resume', { bet: g.bet, staked: g.handBets.reduce((a, b) => a + b, 0), side_bet: g.sideBet });
      if (g.phase !== 'player') return; // mid-settle — the result is on its way
      return emitState(socket, g);
    }
    if (!allow(socket, 'bjDeal', { gapMs: 250, max: 40, windowMs: 10000 })) return;

    dealing.add(userId);
    try {
      const sides = { pp: cleanSide(side && side.pp, bet), t3: cleanSide(side && side.t3, bet) };
      const sideBet = sides.pp + sides.t3;

      // Shuffle first so side bets can be settled in the same balance update as the stake.
      const { seed, hash } = generateSeed();
      const nonce  = await nextNonce(userId);
      const floats = deriveFloats(seed, nonce, 312); // 6 decks = 312 cards
      const shoe   = shuffleWithSeed(buildShoe(6), floats);

      let idx = 0;
      const draw = () => shoe[idx++];

      const playerHand = [draw(), draw()];
      const dealerHand = [draw(), draw()];

      const sideResults = settleSides(sides, playerHand, dealerHand[0]);
      const sidePayout  = sideResults.reduce((a, s) => a + s.payout, 0);

      // Deduct stake + side bets, credit any side bet win, all in one guarded update.
      // Only the main bet stays open (side bets are settled right here).
      const balance = await stakes.take({ query }, userId, 'blackjack', { cost: bet + sideBet, stake: bet, credit: sidePayout });
      if (balance === null) return socket.emit('blackjack:error', { message: 'Insufficient balance' });

      const gameData = {
        userId, bet, seed, hash, nonce, shoe, idx,
        playerHands: [playerHand],
        handBets: [bet],      // stake per hand (splits add hands, doubles double one hand)
        sideBet, sidePayout, sideResults,
        activeHandIdx: 0,
        splitCount: 0,
        dealerHand,
        phase: 'player',
        busy: false,
        cc_balance: balance,
      };
      activeGames.set(userId, gameData);

      // Check for natural blackjack
      const playerTotal = handTotal(playerHand);
      const dealerTotal = handTotal(dealerHand);

      if (playerTotal === 21) {
        // Blackjack — check if dealer also has 21 (push) or player wins 3:2
        if (dealerTotal === 21) {
          await settleGame(socket, gameData, 'push');
        } else {
          await settleGame(socket, gameData, 'blackjack');
        }
        return;
      }

      socket.emit('blackjack:state', {
        game_id:     userId,
        player_hands: gameData.playerHands,
        active_hand:  0,
        dealer_hand:  sanitizeHand(dealerHand, true),
        phase:        'player',
        hash,
        can_double:   true,
        can_split:    playerHand[0].rank === playerHand[1].rank,
        side_results: sideResults,
        cc_balance:   balance,
      });

    } catch (e) { console.error('[bj:deal]', e.message); socket.emit('blackjack:error', { message: 'Server error' }); }
    finally { dealing.delete(userId); }
  });

  socket.on('blackjack:action', async ({ action }) => {
    if (!socket.user) return;
    const userId = socket.user.userId;
    const game   = activeGames.get(userId);
    if (!game || game.phase !== 'player') return;
    // One action at a time per hand: double/split wait on the database, and an
    // action landing in that gap (e.g. stand right after double) used to settle
    // the hand a second time.
    if (game.busy) return;
    if (!allow(socket, 'bjAction', { max: 60, windowMs: 10000 })) return;
    game.busy = true;

    const hand   = game.playerHands[game.activeHandIdx];
    const draw   = () => game.shoe[game.idx++];

    try {
      if (action === 'hit') {
        hand.push(draw());
        const total = handTotal(hand);

        if (total > 21) {
          // Bust this hand
          const morHands = game.activeHandIdx < game.playerHands.length - 1;
          if (morHands) {
            game.activeHandIdx++;
            emitState(socket, game);
          } else {
            await settleGame(socket, game, 'resolve');
          }
        } else {
          emitState(socket, game);
        }

      } else if (action === 'stand') {
        const moreHands = game.activeHandIdx < game.playerHands.length - 1;
        if (moreHands) {
          game.activeHandIdx++;
          emitState(socket, game);
        } else {
          await settleGame(socket, game, 'resolve');
        }

      } else if (action === 'double') {
        if (hand.length !== 2) return;
        const extraAmt = game.handBets[game.activeHandIdx];
        const balance = await stakes.take({ query }, userId, 'blackjack', { cost: extraAmt, mode: 'add' });
        if (balance === null) return socket.emit('blackjack:error', { message: 'Insufficient balance for double' });
        game.handBets[game.activeHandIdx] += extraAmt;
        game.cc_balance = balance;
        hand.push(draw());
        // a doubled hand gets exactly one card — move on to the next split hand, or settle
        if (game.activeHandIdx < game.playerHands.length - 1) {
          game.activeHandIdx++;
          emitState(socket, game);
        } else {
          await settleGame(socket, game, 'resolve');
        }

      } else if (action === 'split') {
        if (hand.length !== 2 || hand[0].rank !== hand[1].rank || game.splitCount >= 2) return;
        // Deduct extra bet
        const balance = await stakes.take({ query }, userId, 'blackjack', { cost: game.bet, mode: 'add' });
        if (balance === null) return socket.emit('blackjack:error', { message: 'Insufficient balance for split' });
        game.handBets.splice(game.activeHandIdx + 1, 0, game.bet);
        game.cc_balance = balance;
        game.splitCount++;
        // Split the hand
        const newHand = [hand.pop()];
        hand.push(draw());
        newHand.push(draw());
        game.playerHands.splice(game.activeHandIdx + 1, 0, newHand);
        emitState(socket, game);
      }
    } catch (e) {
      console.error('[bj:action]', e.message);
      socket.emit('blackjack:error', { message: 'Server error — please refresh your balance' });
    } finally {
      game.busy = false;
    }
  });
}

function emitState(socket, game) {
  const hand = game.playerHands[game.activeHandIdx];
  socket.emit('blackjack:state', {
    game_id:      game.userId,
    player_hands: game.playerHands,
    active_hand:  game.activeHandIdx,
    dealer_hand:  sanitizeHand(game.dealerHand, true),
    phase:        'player',
    can_double:   hand.length === 2,
    can_split:    hand.length === 2 && hand[0].rank === hand[1].rank && game.splitCount < 2,
    side_results: game.sideResults || [],
    cc_balance:   game.cc_balance,
  });
}

async function settleGame(socket, game, reason) {
  // Claim the hand before the first await so nothing can settle it twice.
  if (game.phase === 'settling') return;
  game.phase = 'settling';
  const { userId, seed, hash, nonce, dealerHand, playerHands } = game;
  const handBets = game.handBets || playerHands.map(() => game.bet);
  const sideBet = game.sideBet || 0, sidePayout = game.sidePayout || 0;
  // Side bets were already settled into the balance at the deal; they only count toward the totals here.
  const totalBet = handBets.reduce((a, b) => a + b, 0) + sideBet;
  activeGames.delete(userId);

  // Dealer draws
  if (reason === 'resolve' || reason === 'blackjack') {
    if (reason === 'resolve') {
      const anyAlive = playerHands.some(h => handTotal(h) <= 21);
      if (anyAlive) {
        while (dealerShouldHit(dealerHand)) {
          dealerHand.push(game.shoe[game.idx++]);
        }
      }
    }
  }

  const dealerTotal = handTotal(dealerHand);

  // Calculate payout per hand
  let totalPayout = 0;
  const results = playerHands.map((hand, i) => {
    const bet = handBets[i];
    const total = handTotal(hand);
    let outcome, payout;

    if (reason === 'push') { outcome = 'push'; payout = bet; }
    else if (reason === 'blackjack') { outcome = 'blackjack'; payout = Math.floor(bet * 2.5); }
    else if (total > 21) { outcome = 'bust'; payout = 0; }
    else if (dealerTotal > 21) { outcome = 'win'; payout = bet * 2; }
    else if (total > dealerTotal) { outcome = 'win'; payout = bet * 2; }
    else if (total === dealerTotal) { outcome = 'push'; payout = bet; }
    else { outcome = 'loss'; payout = 0; }

    totalPayout += payout;
    return { hand, total, outcome, payout, bet };
  });

  const handPayout = totalPayout;
  totalPayout += sidePayout;

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    let finalBalance = game.cc_balance;
    if (handPayout > 0) {
      const credit = await client.query(
        `UPDATE users SET cc_balance = cc_balance + $1 WHERE id = $2 RETURNING cc_balance`,
        [handPayout, userId]
      );
      finalBalance = credit.rows[0].cc_balance;
    }
    await stakes.close(client, userId, 'blackjack');
    await recordResult(client, {
      userId, game: 'blackjack', betAmount: totalBet, payoutAmount: totalPayout,
      seed, hash, nonce,
      extra: {
        results: results.map(r => ({ outcome: r.outcome, total: r.total, payout: r.payout })), dealer_total: dealerTotal,
        ...(game.sideResults && game.sideResults.length ? { side_bets: game.sideResults.map(s => ({ key: s.key, bet: s.bet, hit: s.hit, payout: s.payout })) } : {}),
      },
    });
    await recordSoloResult(client, {
      userId, game: 'blackjack', betAmount: totalBet, payoutAmount: totalPayout, ccBalanceAfter: finalBalance,
    });
    await client.query('COMMIT');

    socket.emit('blackjack:result', {
      player_hands: results,
      dealer_hand:  dealerHand,
      dealer_total: dealerTotal,
      total_payout: totalPayout,
      total_bet:    totalBet,
      net:          totalPayout - totalBet,
      side_results: game.sideResults || [],
      seed, cc_balance: finalBalance,
    });

  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[bj:settle]', e.message);
    // Nothing to pay back on a lost hand — the stake is gone either way.
    if (handPayout === 0) await stakes.closeQuietly(userId, 'blackjack');
    socket.emit('blackjack:error', { message: 'Server error while settling — check your balance and contact support if it looks wrong' });
  } finally {
    if (client) client.release();
  }
}

module.exports = registerBlackjackHandlers;
