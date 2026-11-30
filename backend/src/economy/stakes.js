// Open stakes — CC that has left a player's balance for a round that hasn't
// settled yet (crash bets, mines boards, blackjack hands, live PvP pots).
//
// Taking the stake and writing the open_stakes row happen in ONE statement, and
// settling a round deletes the row in the same transaction as the payout. So if
// the process dies mid-round (deploy, crash, reboot), whatever is still in
// open_stakes at the next boot was paid for and never settled: refundAll()
// gives it back.

const { query } = require('../db');

/**
 * Take `cost` from the balance (only if it's covered), add `credit` back in the
 * same update, and record `stake` as open for this game.
 * mode 'open' replaces any stale row, 'add' stacks on top (doubles/splits).
 * Returns the new balance, or null when the balance doesn't cover `cost`.
 */
async function take(db, userId, game, { cost, stake = cost, credit = 0, mode = 'open' }) {
  const onConflict = mode === 'add'
    ? 'amount = open_stakes.amount + EXCLUDED.amount'
    : 'amount = EXCLUDED.amount, created_at = NOW()';
  const r = await db.query(
    `WITH d AS (
       UPDATE users SET cc_balance = cc_balance - $3::bigint + $5::bigint
       WHERE id = $1 AND cc_balance >= $3::bigint
       RETURNING cc_balance
     ), s AS (
       INSERT INTO open_stakes (user_id, game, amount)
       SELECT $1, $2, $4::bigint FROM d
       ON CONFLICT (user_id, game) DO UPDATE SET ${onConflict}
     )
     SELECT cc_balance FROM d`,
    [userId, game, cost, stake, credit]
  );
  return r.rows.length ? r.rows[0].cc_balance : null;
}

/** Mark the round settled. userIds can be one id or an array. */
async function close(db, userIds, game) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (!ids.length) return;
  await db.query(`DELETE FROM open_stakes WHERE game = $2 AND user_id = ANY($1::uuid[])`, [ids, game]);
}

/** Same as close(), but never throws — for loss paths where nothing else is written. */
function closeQuietly(userIds, game) {
  return close({ query }, userIds, game).catch((e) => console.error(`[stakes] close ${game}:`, e.message));
}

const GAME_NAMES = { crash: 'Crash', mines: 'Mines', blackjack: 'Blackjack', pvp: 'PvP' };

/** Boot only: refund every stake a previous process left open. */
async function refundAll() {
  const r = await query(
    `WITH s AS (DELETE FROM open_stakes RETURNING user_id, game, amount),
          agg AS (SELECT user_id, SUM(amount) AS amount FROM s GROUP BY user_id),
          u AS (UPDATE users SET cc_balance = users.cc_balance + agg.amount
                FROM agg WHERE users.id = agg.user_id RETURNING users.id)
     SELECT s.user_id, s.game, s.amount FROM s`
  );
  if (!r.rows.length) return 0;
  const { notify } = require('../notifications');
  for (const row of r.rows) {
    const amount = Number(row.amount);
    notify(row.user_id, {
      type: 'update',
      title: 'Bet refunded',
      text: `The server restarted during your ${GAME_NAMES[row.game] || row.game} round, so your ${amount.toLocaleString('en-US')} CC stake was refunded.`,
      data: { game: row.game, amount },
    });
  }
  return r.rows.length;
}

module.exports = { take, close, closeQuietly, refundAll };
