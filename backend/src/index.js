require('dotenv').config();
const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');
const cors    = require('cors');
const helmet  = require('helmet');

const { query }             = require('./db');
const { verifySocketToken } = require('./auth/middleware');
const { loadBans, isBanned } = require('./admin/bans');

// ── Routes ────────────────────────────────────────────────────────────────────
const authRoutes    = require('./auth/routes');
const dailyRoutes   = require('./economy/daily');
const convertRoutes = require('./economy/balance');
const gameRoutes    = require('./games/routes');
const socialRoutes  = require('./social/leaderboard');
const shopRoutes    = require('./shop/listings');
const cosmeticRoutes = require('./shop/cosmetics');
const progressionRoutes = require('./progression/routes');
const profileRoutes = require('./profile/routes');
const notificationRoutes = require('./notifications/routes');
const notifications = require('./notifications');

// ── Socket handlers ───────────────────────────────────────────────────────────
const registerCrashHandlers     = require('./games/crash');
const registerMinesHandlers     = require('./games/mines');
const registerBlackjackHandlers = require('./games/blackjack');
const registerPvpHandlers       = require('./pvp/matchmaking');
const registerFriendlyHandlers  = require('./pvp/friendly');
const registerGuildHandlers     = require('./social/guilds');

// ── Safety net ────────────────────────────────────────────────────────────────
// Node kills the whole process on an unhandled rejection by default. Several
// socket handlers do async DB work — this is a backstop so a future missed
// try/catch degrades to a logged error instead of taking every player down.
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL-AVOIDED] Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[FATAL-AVOIDED] Uncaught exception:', err);
});

const app    = express();
const server = http.createServer(app);

const allowedOrigins = (origin, callback) => {
  // FRONTEND_URL may be a comma-separated list of origins
  const allowed = [
    ...(process.env.FRONTEND_URL || '').split(','),
    'http://localhost:5173',
  ].map(o => o.trim().replace(/\/$/, '')).filter(Boolean);
  if (!origin || allowed.includes(origin)) {
    callback(null, true);
  } else {
    callback(new Error('Not allowed by CORS'));
  }
};

const io = new Server(server, {
  cors: { origin: allowedOrigins, credentials: true },
});
notifications.setIo(io);

app.use(helmet());
app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json());

app.get('/health', (_req, res) => res.json({ ok: true }));

app.use('/auth',    authRoutes);
app.use('/daily',   dailyRoutes);
app.use('/convert', convertRoutes);
app.use('/games',   gameRoutes);
app.use('/social',  socialRoutes);
app.use('/social',  require('./social/guild-routes')(io));
app.use('/shop',    shopRoutes);
app.use('/cosmetics', cosmeticRoutes);
app.use(progressionRoutes);
app.use('/profile', profileRoutes);
app.use('/notifications', notificationRoutes);
app.use('/admin',   require('./admin/routes')(io));

// ── Socket.io ─────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  socket.on('auth', ({ token } = {}) => {
    // Already authenticated on this socket — don't re-run registration.
    // (Several frontend pages re-emit 'auth' defensively; without this guard
    // every re-emit would stack a brand new set of game/pvp listeners on the
    // same socket, causing every click to fire multiple times.)
    if (socket.user) {
      return socket.emit('auth:ok', { user_id: socket.user.userId, username: socket.user.username });
    }

    if (!token) {
      socket.emit('auth:error', { message: 'No token provided' });
      return socket.disconnect(true);
    }
    try {
      const payload = verifySocketToken(token);
      if (isBanned(payload.userId)) {
        socket.emit('auth:error', { message: 'Account banned' });
        return socket.disconnect(true);
      }
      socket.user = { userId: payload.userId, username: payload.username };
      socket.join(`user:${payload.userId}`);
      socket.emit('auth:ok', { user_id: payload.userId, username: payload.username });
      console.log(`[socket] authenticated: ${payload.username}`);

      const pvp = require('./pvp/matchmaking');
      if (pvp.userSocket) pvp.userSocket.set(payload.userId, socket);

      registerCrashHandlers(io, socket);
      registerMinesHandlers(io, socket);
      registerBlackjackHandlers(io, socket);
      registerPvpHandlers(io, socket);    // PvP — needs io for broadcasting
      registerFriendlyHandlers(io, socket); // Guild friendly matches
      registerGuildHandlers(io, socket);

    } catch (err) {
      socket.emit('auth:error', { message: 'Invalid or expired token' });
      socket.disconnect(true);
    }
  });

  socket.on('disconnect', () => {
    if (socket.user) console.log(`[socket] disconnected: ${socket.user.username}`);
  });
});

// Idempotent schema upgrades, applied before we take traffic so a deploy never
// serves code that reads columns the database doesn't have yet.
async function ensureSchema() {
  try {
    await query(`ALTER TABLE guilds ADD COLUMN IF NOT EXISTS icon    VARCHAR(16) NOT NULL DEFAULT '🏰'`);
    await query(`ALTER TABLE guilds ADD COLUMN IF NOT EXISTS icon_bg VARCHAR(9)  NOT NULL DEFAULT '#10b981'`);
    // progression stats (see migrations/004_user_stats.sql)
    await query(`CREATE TABLE IF NOT EXISTS user_stats (
      user_id             UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      total_games         INT         NOT NULL DEFAULT 0,
      total_wins          INT         NOT NULL DEFAULT 0,
      biggest_win         BIGINT      NOT NULL DEFAULT 0,
      biggest_loss        BIGINT      NOT NULL DEFAULT 0,
      bankruptcy_count    INT         NOT NULL DEFAULT 0,
      total_pvp_wins      INT         NOT NULL DEFAULT 0,
      pvp_win_streak      INT         NOT NULL DEFAULT 0,
      best_pvp_win_streak INT         NOT NULL DEFAULT 0,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // admin panel: roles, bans, audit log
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin   BOOLEAN NOT NULL DEFAULT FALSE`);
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at  TIMESTAMPTZ`);
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason VARCHAR(200)`);
    await query(`CREATE TABLE IF NOT EXISTS admin_log (
      id             BIGSERIAL   PRIMARY KEY,
      admin_id       UUID        REFERENCES users(id) ON DELETE SET NULL,
      admin_username VARCHAR(32),
      action         VARCHAR(40) NOT NULL,
      target_type    VARCHAR(20),
      target_id      TEXT,
      detail         JSONB,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE INDEX IF NOT EXISTS idx_admin_log_created ON admin_log (created_at DESC)`);
    // marketplace: one live listing per item, and no listings for items the seller no longer owns
    await query(`DELETE FROM shop_listings l USING user_cosmetics uc
                 WHERE l.sold_at IS NULL AND uc.id = l.user_cosmetic_id AND uc.user_id <> l.seller_id`);
    await query(`DELETE FROM shop_listings a USING shop_listings b
                 WHERE a.sold_at IS NULL AND b.sold_at IS NULL AND a.user_cosmetic_id = b.user_cosmetic_id AND a.listed_at > b.listed_at`);
    await query(`DELETE FROM shop_listings a USING shop_listings b
                 WHERE a.sold_at IS NULL AND b.sold_at IS NULL AND a.user_cosmetic_id = b.user_cosmetic_id AND a.listed_at = b.listed_at AND a.id > b.id`);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_shop_listings_live ON shop_listings (user_cosmetic_id) WHERE sold_at IS NULL`);
    // slots warmth overrides (see migrations/005_slots_mood_override.sql)
    await query(`CREATE TABLE IF NOT EXISTS slots_mood_overrides (
      date   VARCHAR(10) PRIMARY KEY,
      mood   VARCHAR(10) NOT NULL,
      set_by UUID        REFERENCES users(id) ON DELETE SET NULL,
      set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // ADMIN_USERNAMES (comma-separated) in .env decides who is an admin
    if (process.env.ADMIN_USERNAMES !== undefined) {
      const admins = process.env.ADMIN_USERNAMES.split(',').map((s) => s.trim()).filter(Boolean);
      await query(`UPDATE users SET is_admin = (username = ANY($1::text[])) WHERE is_admin <> (username = ANY($1::text[]))`, [admins]);
      console.log(`[admin] admins: ${admins.join(', ') || '(none)'}`);
    }
    await notifications.ensureSchema();
    await query(`CREATE TABLE IF NOT EXISTS pack_pulls (
      id          BIGSERIAL   PRIMARY KEY,
      user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pack_type   VARCHAR(20) NOT NULL,
      cosmetic_id UUID        NOT NULL REFERENCES cosmetics_catalog(id) ON DELETE CASCADE,
      rarity      VARCHAR(12) NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE INDEX IF NOT EXISTS idx_pack_pulls_recent ON pack_pulls (pack_type, created_at DESC)`);
    console.log('[DB] Schema up to date ✓');
  } catch (err) { console.error('[DB] Schema upgrade failed:', err.message); }
  // Own try: games can't take a stake without open_stakes, so an unrelated
  // upgrade failing above must never skip this.
  try {
    // stakes taken for rounds that haven't settled yet (see economy/stakes.js)
    await query(`CREATE TABLE IF NOT EXISTS open_stakes (
      user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game       VARCHAR(20) NOT NULL,
      amount     BIGINT      NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, game)
    )`);
    // hot-path indexes (see migrations/008_perf.sql)
    await query(`CREATE INDEX IF NOT EXISTS idx_users_cc_balance       ON users (cc_balance DESC)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_hall_of_fame_user_trig ON hall_of_fame (user_id, trigger)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_game_results_user_game ON game_results (user_id, game)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_donations_sender       ON donations (sender_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_donations_receiver     ON donations (receiver_id)`);
  } catch (err) { console.error('[DB] open_stakes / index setup failed:', err.message); }
  // cosmetics round 2 catalog rows (see migrations/006_cosmetics_round2.sql).
  // Own try so a seeding problem can never block the schema upgrades above.
  try {
    const added = await require('./shop/catalog-round2').seedRound2Catalog(query);
    console.log(`[cosmetics] round 2 catalog: ${added} item(s) added`);
  } catch (err) { console.error('[cosmetics] Seeding round 2 catalog failed:', err.message); }
  // Anything still in open_stakes was paid for by a round the previous process
  // never finished (deploy/restart mid-round) — give it back before taking traffic.
  try { const n = await require('./economy/stakes').refundAll(); if (n) console.log(`[stakes] refunded ${n} open stake(s) from before the restart`); }
  catch (err) { console.error('[stakes] Refunding open stakes failed:', err.message); }
  await loadBans();
  try { const n = await require('./games/slots').loadMoodOverrides(); if (n) console.log(`[slots] ${n} mood override(s) loaded`); }
  catch (err) { console.error('[slots] Loading mood overrides failed:', err.message); }
}

const PORT = process.env.PORT || 3001;
ensureSchema().then(() => server.listen(PORT, async () => {
  console.log(`[server] Listening on port ${PORT}`);
  try { await query('SELECT 1'); console.log('[DB] Connected ✓'); }
  catch (err) { console.error('[DB] Connection failed:', err.message); }

  // ── Phase 8 cron jobs ─────────────────────────────────────────────────────
  require('./jobs/weekly-badge').start();
  require('./jobs/hos-cleanup').start();
  notifications.start();
}));

module.exports = { app, io };
