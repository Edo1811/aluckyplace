// Notifications — the inbox behind the bell on the home page.
//
// Every notification is saved (so the inbox survives reloads) and pushed live
// over the socket. Read ones delete themselves a day after being read; the
// sweep runs every 10 minutes and when someone opens their inbox.
//
// Types: donation, guild, invite, achievement, sale, update, survey.

const { query } = require('../db');

const TYPES = new Set(['donation', 'guild', 'invite', 'achievement', 'sale', 'update', 'survey']);
const READ_TTL = "INTERVAL '1 day'";
const UNREAD_TTL = "INTERVAL '30 days'";   // safety net so ignored inboxes don't grow forever

let io = null;
function setIo(socketServer) { io = socketServer; }

const clip = (s, n) => String(s ?? '').slice(0, n);

function shape(row) {
  return {
    id: Number(row.id), type: row.type, title: row.title, text: row.text,
    data: row.data || {}, created_at: row.created_at, read_at: row.read_at,
  };
}

/**
 * Save + push one notification. `db` can be a transaction client so the row
 * only exists if the surrounding transaction commits.
 */
async function notify(userId, { type, title, text = '', data = {} }, db = null) {
  if (!userId || !TYPES.has(type)) return null;
  try {
    const run = db ? (sql, v) => db.query(sql, v) : query;
    const r = await run(
      `INSERT INTO notifications (user_id, type, title, text, data)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, type, title, text, data, created_at, read_at`,
      [userId, type, clip(title, 120), clip(text, 300), JSON.stringify(data || {})]
    );
    const n = shape(r.rows[0]);
    // inside a transaction: wait a tick so the commit usually lands first
    const emit = () => { try { io && io.to(`user:${userId}`).emit('notification', n); } catch { /* noop */ } };
    if (db) setTimeout(emit, 50); else emit();
    return n;
  } catch (e) {
    console.error('[notify]', e.message);
    return null;
  }
}

/** One notification for every (non-banned) player — game updates and surveys. */
async function notifyAll({ type, title, text = '', data = {} }) {
  if (!TYPES.has(type)) return 0;
  const r = await query(
    `INSERT INTO notifications (user_id, type, title, text, data)
     SELECT id, $1, $2, $3, $4 FROM users WHERE banned_at IS NULL`,
    [type, clip(title, 120), clip(text, 300), JSON.stringify(data || {})]
  );
  // everyone online refetches their inbox; cheaper than one emit per row
  try { io && io.emit('notification:refresh', { type, title: clip(title, 120) }); } catch { /* noop */ }
  return r.rowCount;
}

async function sweep(userId = null) {
  try {
    const where = userId ? 'AND user_id = $1' : '';
    const args = userId ? [userId] : [];
    await query(
      `DELETE FROM notifications
       WHERE ((read_at IS NOT NULL AND read_at < NOW() - ${READ_TTL})
          OR (read_at IS NULL AND created_at < NOW() - ${UNREAD_TTL})) ${where}`,
      args
    );
  } catch (e) { console.error('[notifications/sweep]', e.message); }
}

function start() {
  setInterval(() => sweep(), 10 * 60 * 1000).unref();
}

async function ensureSchema() {
  await query(`CREATE TABLE IF NOT EXISTS notifications (
    id         BIGSERIAL    PRIMARY KEY,
    user_id    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       VARCHAR(20)  NOT NULL,
    title      VARCHAR(120) NOT NULL,
    text       VARCHAR(300) NOT NULL DEFAULT '',
    data       JSONB        NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    read_at    TIMESTAMPTZ
  )`);
  await query(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at DESC)`);
  await query(`CREATE TABLE IF NOT EXISTS surveys (
    id         BIGSERIAL    PRIMARY KEY,
    title      VARCHAR(120) NOT NULL,
    body       VARCHAR(300) NOT NULL,
    options    JSONB        NOT NULL,
    created_by UUID         REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    closed_at  TIMESTAMPTZ
  )`);
  await query(`CREATE TABLE IF NOT EXISTS survey_votes (
    survey_id BIGINT      NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
    user_id   UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    choice    SMALLINT    NOT NULL,
    voted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (survey_id, user_id)
  )`);
}

module.exports = { setIo, notify, notifyAll, sweep, start, ensureSchema, shape, TYPES };
