// Phase 7 — Progression engine
// Single place where win streaks, lifetime stats, achievements, and
// challenges get updated. Called from inside the SAME transaction as the
// result write at every solo game, PvP match, and daily-claim call site.
//
// Of the 25 achievements / 24 challenges in balance.md, 9 depend on systems
// that don't exist until Phase 8 (guilds, leaderboard, Hall of Fame/Shame,
// weekly badge) and are NOT implemented here:
//   Achievements: 4 (Top 10), 15 (Guild Founder), 16 (Generous),
//                 17 (Hall of Shame), 18 (Hall of Fame), 22 (Week Champion)
//   Challenges:   5 (Guild Member), 14 (Donator), 17 (Leaderboard Climber)
// unlockAchievement / bumpChallengeProgress are exported so Phase 8 code
// can call them directly once those systems exist — see the TODO comments
// left in social/guilds.js, social/hall.js, and jobs/weekly-badge.js.
//
// Phase 8 update: the Hall of Fame/Shame + top-10 checks below are now wired in.

const { checkHofTriggers, checkHosTriggers } = require('../social/hall');

// Top-10 all-time (by CC): fewer than 10 players strictly richer. With the
// users(cc_balance) index this reads at most 10 index entries.
async function isTopTen(client, balance) {
  const r = await client.query(
    `SELECT 1 FROM users WHERE cc_balance > $1 ORDER BY cc_balance DESC OFFSET 9 LIMIT 1`,
    [balance]
  );
  return r.rows.length === 0;
}

// ── Static metadata (balance.md) ─────────────────────────────────────────────

const ACHIEVEMENTS_META = {
  1:  { emoji: '🎰', name: 'First Spin',       description: 'Play Slots for the first time' },
  2:  { emoji: '💀', name: 'First Broke',      description: 'Go bankrupt for the first time' },
  3:  { emoji: '🔥', name: 'Week Streak',      description: 'Maintain a 7-day daily claim streak' },
  4:  { emoji: '👑', name: 'Top 10',           description: 'Reach the top 10 on the leaderboard' },
  5:  { emoji: '⚡', name: 'Speed Gambler',    description: 'Play 10 games within a single hour' },
  6:  { emoji: '🃏', name: 'Card Shark',       description: 'Win 50 Blackjack games' },
  7:  { emoji: '💎', name: 'Hold the Line',    description: 'Cash out at 20× or higher in Crash' },
  8:  { emoji: '🌙', name: 'Night Owl',        description: 'Play between 2:00–4:00 AM server time' },
  9:  { emoji: '🎯', name: 'High Risk',        description: 'Win a Dice bet with ≤5% win chance' },
  10: { emoji: '🏆', name: 'Champion',         description: 'Win 250 total games' },
  11: { emoji: '💸', name: 'Big Spender',      description: 'Place a single bet of 25,000 CC or more' },
  12: { emoji: '🤑', name: 'Jackpot',          description: 'Hit 3× Diamond in Slots (100× payout)' },
  13: { emoji: '👻', name: 'Minefield',        description: 'Reveal 15 or more tiles in a single Mines round' },
  14: { emoji: '🎲', name: 'Hot Dice',         description: 'Win 5 Dice bets in a row' },
  15: { emoji: '🔱', name: 'Guild Founder',    description: 'Create a guild' },
  16: { emoji: '🌟', name: 'Generous',         description: 'Receive 20 lifetime donations from guild members' },
  17: { emoji: '⚰️', name: 'Hall of Shame',    description: 'Appear in the Hall of Shame' },
  18: { emoji: '🏅', name: 'Hall of Fame',     description: 'Appear in the Hall of Fame' },
  19: { emoji: '🎭', name: 'Duelist',          description: 'Win 10 Duels matches' },
  20: { emoji: '🃏', name: 'Uno Out',          description: 'Win 10 Uno matches' },
  21: { emoji: '💔', name: 'Underdog',         description: 'Win a PvP match where the opponent had 5× your balance' },
  22: { emoji: '👑', name: 'Week Champion',    description: 'Win the "Richest MF This Week" badge' },
  23: { emoji: '☠️', name: 'Repeat Offender',  description: 'Go bankrupt 3 times' },
  24: { emoji: '🐉', name: 'Loaded',           description: 'Reach a balance of 100,000 CC' },
  25: { emoji: '♾️', name: 'Devoted',          description: 'Maintain a 30-day daily claim streak' },
};

const CHALLENGES_META = {
  1:  { name: 'First Bet',            description: 'Place your first bet in any game',              reward_a: 1,  target: 1 },
  2:  { name: 'First Win',            description: 'Win your first game',                           reward_a: 1,  target: 1 },
  3:  { name: 'Daily Ritual',         description: 'Maintain a 7-day daily claim streak',            reward_a: 3,  target: 7 },
  4:  { name: 'PvP Debut',            description: 'Complete your first PvP match',                  reward_a: 2,  target: 1 },
  5:  { name: 'Guild Member',         description: 'Join a guild',                                   reward_a: 2,  target: 1 },
  6:  { name: 'Broke Life',           description: 'Go bankrupt for the first time',                 reward_a: 3,  target: 1 },
  7:  { name: 'Crash and Learn',      description: 'Play 10 Crash rounds',                           reward_a: 2,  target: 10 },
  8:  { name: 'Win Streak',           description: 'Win 5 in a row in any single game',              reward_a: 5,  target: 5 },
  9:  { name: 'Century',              description: 'Win 100 total games',                            reward_a: 10, target: 100 },
  10: { name: 'High Roller',          description: 'Reach a balance of 50,000 CC',                   reward_a: 8,  target: 50000 },
  11: { name: 'Double or Nothing',    description: 'Win a Coinflip worth 10,000+ CC',                reward_a: 8,  target: 1 },
  12: { name: 'Mines Expert',         description: 'Reveal 10 tiles in a single Mines round',        reward_a: 10, target: 10 },
  13: { name: 'Crash King',           description: 'Cash out at 10× or higher in Crash',             reward_a: 8,  target: 1 },
  14: { name: 'Donator',              description: 'Donate to 10 different guild members',           reward_a: 5,  target: 10 },
  15: { name: 'PvP Victor',           description: 'Win 25 PvP matches total',                       reward_a: 12, target: 25 },
  16: { name: 'Comeback Kid',         description: 'Return from bankruptcy to 10,000+ CC',           reward_a: 20, target: 1 },
  17: { name: 'Leaderboard Climber',  description: 'Reach top 10 on the all-time leaderboard',       reward_a: 25, target: 1 },
  18: { name: 'Consistent',           description: 'Maintain a 14-day daily claim streak',           reward_a: 20, target: 14 },
  19: { name: 'Crash God',            description: 'Cash out at 25× or higher in Crash',             reward_a: 30, target: 1 },
  20: { name: 'Legend',               description: 'Win 500 total games',                            reward_a: 40, target: 500 },
  21: { name: 'Five Times Under',     description: 'Go bankrupt 5 times total',                      reward_a: 15, target: 5 },
  22: { name: 'Mines Master',         description: 'Clear all 20 safe tiles in a single Mines round', reward_a: 50, target: 1 },
  23: { name: 'True High Roller',     description: 'Reach a balance of 200,000 CC',                  reward_a: 50, target: 200000 },
  24: { name: 'Unstoppable',          description: 'Win 10 PvP matches in a row',                    reward_a: 35, target: 10 },
};

// ── Done-cache ────────────────────────────────────────────────────────────────
// Per user: achievements already unlocked and challenges already completed.
// Once something is done it never changes, so its check is skipped entirely —
// that's most of the per-game queries for anyone who has played a while.
// Only COMMITTED state ever goes in (loaded from the DB, or proven to predate
// this transaction), so a rolled-back game can never mark something done.
const DONE_TTL = 10 * 60 * 1000;
const doneCache = new Map();   // userId -> { ach: Set, ch: Set, at }

async function doneFor(client, userId) {
  const hit = doneCache.get(userId);
  if (hit && Date.now() - hit.at < DONE_TTL) return hit;
  const r = await client.query(
    `SELECT 'a' AS k, achievement_id AS id FROM achievements WHERE user_id = $1
     UNION ALL
     SELECT 'c', challenge_id FROM challenges WHERE user_id = $1 AND completed_at IS NOT NULL`,
    [userId]
  );
  const d = { ach: new Set(), ch: new Set(), at: Date.now() };
  for (const row of r.rows) (row.k === 'a' ? d.ach : d.ch).add(Number(row.id));
  if (doneCache.size > 20000) doneCache.clear();
  doneCache.set(userId, d);
  return d;
}

// Collects every achievement/challenge update for one user during one game
// and writes them in (at most) two statements.
async function collector(client, userId) {
  const d = await doneFor(client, userId);
  const ach = new Set();
  const ch = new Map();   // challengeId -> progress (max wins)
  return {
    done: d,
    A(id) { if (!d.ach.has(id)) ach.add(id); },
    C(id, progress) {
      if (d.ch.has(id) || !CHALLENGES_META[id]) return;
      const p = Math.max(0, Math.floor(Number(progress) || 0));
      ch.set(id, Math.max(ch.get(id) || 0, p));
    },
    async flush() {
      if (ch.size) await writeChallenges(client, userId, [...ch], d);
      if (ach.size) await writeAchievements(client, userId, [...ach], d);
    },
  };
}

// progress only ever moves up; completed_at is set once and never cleared,
// matching "one-time completion only" from balance.md.
async function writeChallenges(client, userId, list, d) {
  const ids = [], progress = [], targets = [];
  for (const [id, p] of list) {
    const target = CHALLENGES_META[id].target;
    ids.push(id); progress.push(Math.min(p, target)); targets.push(target);
  }
  const r = await client.query(
    `INSERT INTO challenges (user_id, challenge_id, progress, completed_at)
     SELECT $1, x.id, x.p, CASE WHEN x.p >= x.t THEN NOW() END
     FROM unnest($2::int[], $3::int[], $4::int[]) AS x(id, p, t)
     ON CONFLICT (user_id, challenge_id) DO UPDATE SET
       progress = GREATEST(challenges.progress, EXCLUDED.progress),
       completed_at = COALESCE(challenges.completed_at, EXCLUDED.completed_at)
     RETURNING challenge_id, (completed_at IS NOT NULL AND completed_at < NOW()) AS was_done`,
    [userId, ids, progress, targets]
  );
  // completed in an earlier (committed) transaction → safe to skip from now on
  for (const row of r.rows) if (row.was_done && d) d.ch.add(Number(row.challenge_id));
}

async function writeAchievements(client, userId, ids, d) {
  const r = await client.query(
    `INSERT INTO achievements (user_id, achievement_id)
     SELECT $1, unnest($2::smallint[])
     ON CONFLICT DO NOTHING
     RETURNING achievement_id`,
    [userId, ids]
  );
  const fresh = new Set(r.rows.map((row) => Number(row.achievement_id)));
  for (const id of ids) {
    if (!fresh.has(id)) { if (d) d.ach.add(id); continue; } // was already there
    // First time only: drop it in the player's inbox (same transaction).
    const meta = ACHIEVEMENTS_META[id];
    if (meta) {
      await require('../notifications').notify(userId, {
        type: 'achievement',
        title: `Achievement unlocked: ${meta.name}`,
        text: meta.description,
        data: { achievement_id: id, emoji: meta.emoji },
      }, client);
    }
  }
}

// ── Single-item primitives (used by guild routes) ────────────────────────────
async function unlockAchievement(client, userId, achievementId) {
  const d = doneCache.get(userId);
  if (d && d.ach.has(achievementId)) return;
  await writeAchievements(client, userId, [achievementId], d);
}

async function bumpChallengeProgress(client, userId, challengeId, newProgress) {
  if (!CHALLENGES_META[challengeId]) return; // unknown challenge — no-op
  const d = doneCache.get(userId);
  if (d && d.ch.has(challengeId)) return;
  await writeChallenges(client, userId, [[challengeId, Math.max(0, Math.floor(Number(newProgress) || 0))]], d);
}

// ── user_stats (one upsert each) ──────────────────────────────────────────────

async function bumpSoloStats(client, userId, { won, net, broke }) {
  const res = await client.query(
    `INSERT INTO user_stats (user_id, total_games, total_wins, biggest_win, biggest_loss, bankruptcy_count)
     VALUES ($1, 1, $2::int, GREATEST($3::bigint, 0), GREATEST(-$3::bigint, 0), $4::int)
     ON CONFLICT (user_id) DO UPDATE SET
       total_games      = user_stats.total_games + 1,
       total_wins       = user_stats.total_wins + EXCLUDED.total_wins,
       biggest_win      = GREATEST(user_stats.biggest_win,  EXCLUDED.biggest_win),
       biggest_loss     = GREATEST(user_stats.biggest_loss, EXCLUDED.biggest_loss),
       bankruptcy_count = user_stats.bankruptcy_count + EXCLUDED.bankruptcy_count,
       updated_at       = NOW()
     RETURNING total_games, total_wins, biggest_win, biggest_loss, bankruptcy_count`,
    [userId, won ? 1 : 0, net, broke ? 1 : 0]
  );
  return res.rows[0];
}

async function bumpPvpStats(client, userId, won, broke = false) {
  const res = await client.query(
    `INSERT INTO user_stats (user_id, total_pvp_wins, pvp_win_streak, best_pvp_win_streak, bankruptcy_count)
     VALUES ($1, $2::int, $2::int, $2::int, $3::int)
     ON CONFLICT (user_id) DO UPDATE SET
       total_pvp_wins      = user_stats.total_pvp_wins + EXCLUDED.total_pvp_wins,
       pvp_win_streak      = CASE WHEN $2::int = 1 THEN user_stats.pvp_win_streak + 1 ELSE 0 END,
       best_pvp_win_streak = GREATEST(user_stats.best_pvp_win_streak, CASE WHEN $2::int = 1 THEN user_stats.pvp_win_streak + 1 ELSE 0 END),
       bankruptcy_count    = user_stats.bankruptcy_count + EXCLUDED.bankruptcy_count,
       updated_at = NOW()
     RETURNING total_pvp_wins, pvp_win_streak, best_pvp_win_streak, bankruptcy_count`,
    [userId, won ? 1 : 0, broke ? 1 : 0]
  );
  return res.rows[0];
}

// ── Win streak (per specific game — separate axis from user_stats) ──────────
// outcome: 'win' | 'loss' | 'neutral' (push) — neutral leaves the streak untouched
async function updateWinStreak(client, userId, game, outcome) {
  const r = await client.query(
    `INSERT INTO win_streaks (user_id, game, current_streak, best_streak, updated_at)
     VALUES ($1, $2, $3::int, $3::int, NOW())
     ON CONFLICT (user_id, game) DO UPDATE SET
       current_streak = CASE $4::text WHEN 'win'  THEN win_streaks.current_streak + 1
                                      WHEN 'loss' THEN 0
                                      ELSE win_streaks.current_streak END,
       best_streak    = GREATEST(win_streaks.best_streak,
                                 CASE WHEN $4::text = 'win' THEN win_streaks.current_streak + 1 ELSE 0 END),
       updated_at     = NOW()
     RETURNING current_streak, best_streak`,
    [userId, game, outcome === 'win' ? 1 : 0, outcome]
  );
  return { current_streak: Number(r.rows[0].current_streak), best_streak: Number(r.rows[0].best_streak) };
}

// ── Solo games — call from inside the same transaction as recordResult ──────
// extra: per-game fields used for achievement checks (see call sites for
// exactly what each game passes — pWin for dice, jackpot for slots, picks/
// full_clear for mines, cashout_multiplier for crash).
async function recordSoloResult(client, { userId, game, betAmount, payoutAmount, ccBalanceAfter, extra = {} }) {
  // pg returns BIGINT as text — compare numbers, not strings ("0" === 0 was never true).
  const bal = Number(ccBalanceAfter);
  const bet = Number(betAmount);
  const net = Number(payoutAmount) - bet;
  const outcome = net > 0 ? 'win' : net < 0 ? 'loss' : 'neutral';
  const won = outcome === 'win';
  const broke = bal === 0;

  const p = await collector(client, userId);
  const { A, C, done } = p;

  // Universal — first bet ever / first win ever
  C(1, 1);
  if (won) C(2, 1);

  // Per-game win streak + cross-game "5 in a row" challenge
  const { current_streak } = await updateWinStreak(client, userId, game, outcome);
  if (current_streak >= 5) C(8, current_streak);

  // Lifetime solo stats (bankruptcy counted in the same upsert)
  const stats = await bumpSoloStats(client, userId, { won, net, broke });
  const totalWins = Number(stats.total_wins);
  if (totalWins >= 250) A(10); // Champion
  C(9, totalWins);             // Century
  C(20, totalWins);            // Legend

  // Big Spender — single bet size, independent of outcome
  if (bet >= 25000) A(11);

  // Balance milestones
  if (bal >= 100000) A(24); // Loaded
  C(10, bal);               // High Roller
  C(23, bal);               // True High Roller

  // Bankruptcy / comeback
  const bankruptcies = Number(stats.bankruptcy_count);
  if (broke) {
    A(2);                              // First Broke
    C(6, 1);                           // Broke Life
    if (bankruptcies >= 3) A(23);      // Repeat Offender
    C(21, bankruptcies);               // Five Times Under
  } else if (bankruptcies > 0 && bal >= 10000) {
    C(16, 1);                          // Comeback Kid
  }

  // Night Owl — server (UTC) hour 2:00–4:00
  const hourUTC = new Date().getUTCHours();
  if (hourUTC >= 2 && hourUTC < 4) A(8);

  // Speed Gambler — 10 games within the last hour (only until unlocked)
  if (!done.ach.has(5)) {
    const recent = await client.query(
      `SELECT COUNT(*) FROM game_results WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [userId]
    );
    if (Number(recent.rows[0].count) >= 10) A(5);
  }

  // Per-game specific checks
  switch (game) {
    case 'slots':
      A(1);                       // First Spin
      if (extra.jackpot) A(12);   // Jackpot
      break;

    case 'dice':
      if (won && typeof extra.pWin === 'number' && extra.pWin <= 0.05) A(9); // High Risk
      if (won && current_streak >= 5) A(14);                                  // Hot Dice
      break;

    case 'mines':
      if (extra.picks >= 15) A(13);       // Minefield
      C(12, extra.picks || 0);            // Mines Expert
      if (extra.full_clear) C(22, 1);     // Mines Master
      break;

    case 'crash': {
      const mult = extra.cashout_multiplier;
      if (mult) {
        if (mult >= 20) A(7);       // Hold the Line
        if (mult >= 10) C(13, 1);   // Crash King
        if (mult >= 25) C(19, 1);   // Crash God
      }
      if (!done.ch.has(7)) {        // Crash and Learn — count only until it's done
        const crashCount = await client.query(
          `SELECT COUNT(*) FROM game_results WHERE user_id = $1 AND game = 'crash'`, [userId]
        );
        C(7, Number(crashCount.rows[0].count));
      }
      break;
    }

    case 'blackjack': {
      if (!done.ach.has(6)) {       // Card Shark — count only until it's unlocked
        const bjWins = await client.query(
          `SELECT COUNT(*) FROM game_results WHERE user_id = $1 AND game = 'blackjack' AND net > 0`, [userId]
        );
        if (Number(bjWins.rows[0].count) >= 50) A(6);
      }
      break;
    }
  }

  // Leaderboard rank — skipped once both rewards are in
  if ((!done.ach.has(4) || !done.ch.has(17)) && await isTopTen(client, bal)) { A(4); C(17, 1); }

  await p.flush();

  // ── Phase 8 — Hall of Fame/Shame (same transaction) ──────
  const ccBefore = bal - net;
  await checkHofTriggers(client, { userId, game, net, balanceBefore: ccBefore, balanceAfter: bal, streak: current_streak });
  await checkHosTriggers(client, { userId, game, net, balanceBefore: ccBefore, balanceAfter: bal });
}

// ── PvP — call from inside a transaction around the awardWinner/autoWin
// commit point, after the pvp_matches row for this match has been inserted
// (per-game lifetime totals query that table directly). ─────────────────────
async function recordPvpResult(client, match, winnerId, loserId) {
  const { game, bet1, bet2, pot, player1, player2 } = match;
  const winnerBet = Number(player1.userId === winnerId ? bet1 : bet2);
  const loserBet  = Number(player1.userId === winnerId ? bet2 : bet1);

  const balRes = await client.query(
    `SELECT id, cc_balance FROM users WHERE id IN ($1, $2)`,
    [winnerId, loserId]
  );
  const balances = {};
  for (const row of balRes.rows) balances[row.id] = Number(row.cc_balance);
  const winnerBalance = balances[winnerId];
  const loserBalance  = balances[loserId];
  const loserBroke = loserBalance === 0;

  const w = await collector(client, winnerId);
  const l = await collector(client, loserId);

  // First PvP match — both players
  w.C(4, 1);
  l.C(4, 1);

  // Big Spender — either player's bet
  if (winnerBet >= 25000) w.A(11);
  if (loserBet  >= 25000) l.A(11);

  // Lifetime PvP totals + cross-game win streak (loser's bankruptcy in the same upsert)
  const winnerPvp = await bumpPvpStats(client, winnerId, true);
  const loserPvp  = await bumpPvpStats(client, loserId, false, loserBroke);
  w.C(15, winnerPvp.total_pvp_wins); // PvP Victor
  w.C(24, winnerPvp.pvp_win_streak); // Unstoppable

  // Per-game PvP totals (this match is already in pvp_matches by this point)
  if (game === 'duels' || game === 'uno') {
    const achId = game === 'duels' ? 19 : 20;
    if (!w.done.ach.has(achId)) {
      const countRes = await client.query(
        `SELECT COUNT(*) FROM pvp_matches WHERE winner_id = $1 AND game = $2`,
        [winnerId, game]
      );
      if (Number(countRes.rows[0].count) >= 10) w.A(achId);
    }
  }

  // Double or Nothing — win a Coinflip worth 10,000+ CC
  if (game === 'coinflip' && pot >= 10000) w.C(11, 1);

  // Underdog — opponent had 5x your balance at match (queue) time
  const winnerStartBal = Number(player1.userId === winnerId ? player1.ccBalance : player2.ccBalance);
  const loserStartBal  = Number(player1.userId === winnerId ? player2.ccBalance : player1.ccBalance);
  if (winnerStartBal > 0 && loserStartBal >= winnerStartBal * 5) w.A(21);

  // Balance milestones — only the winner can newly cross these by winning
  if (winnerBalance >= 100000) w.A(24); // Loaded
  w.C(10, winnerBalance);               // High Roller
  w.C(23, winnerBalance);               // True High Roller

  // Bankruptcy — only the loser can newly hit 0 by losing
  if (loserBroke) {
    const bk = Number(loserPvp.bankruptcy_count);
    l.A(2);                    // First Broke
    l.C(6, 1);                 // Broke Life
    if (bk >= 3) l.A(23);      // Repeat Offender
    l.C(21, bk);               // Five Times Under
  }

  // Leaderboard rank
  if ((!w.done.ach.has(4) || !w.done.ch.has(17)) && await isTopTen(client, winnerBalance)) { w.A(4); w.C(17, 1); }

  await w.flush();
  await l.flush();

  // ── Phase 8 — Hall of Fame/Shame (same transaction) ──────
  const winnerNet = Number(pot) - winnerBet;
  const loserNet  = -loserBet;
  await checkHofTriggers(client, { userId: winnerId, game, net: winnerNet, balanceBefore: winnerBalance - winnerNet, balanceAfter: winnerBalance });
  await checkHosTriggers(client, { userId: loserId,  game, net: loserNet,  balanceBefore: loserBalance - loserNet,   balanceAfter: loserBalance });
}

// ── Daily streaks — call from daily.js right before COMMIT ──────────────────
async function recordDailyStreak(client, userId, newStreak) {
  const p = await collector(client, userId);
  if (newStreak >= 7)  p.A(3);  // Week Streak
  if (newStreak >= 30) p.A(25); // Devoted
  p.C(3, newStreak);            // Daily Ritual (target 7)
  p.C(18, newStreak);           // Consistent (target 14)
  await p.flush();
}

module.exports = {
  ACHIEVEMENTS_META,
  CHALLENGES_META,
  unlockAchievement,
  bumpChallengeProgress,
  recordSoloResult,
  recordPvpResult,
  recordDailyStreak,
};
