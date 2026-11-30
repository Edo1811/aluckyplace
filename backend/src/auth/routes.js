const router  = require('express').Router();
const password = require('./password');
const jwt     = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { query } = require('../db');
const { requireAuth } = require('./middleware');
const limit = require('./rateLimit');

const JWT_EXPIRY  = '7d';

// New usernames: letters, numbers and underscores only. They end up in other
// players' UIs everywhere, so nothing that could be read as HTML gets in.
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE    = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const MIN_PASSWORD = 8;

const MIN15 = 15 * 60 * 1000, HOUR = 60 * 60 * 1000;
const LOGIN_FAILS_PER_NAME = 10;   // wrong passwords for one account per 15 min
const LOGIN_TRIES_PER_IP   = 30;   // login attempts from one IP per 15 min
const SIGNUPS_PER_IP       = 5;    // new accounts from one IP per hour

const tooMany = (res, key, windowMs) => {
  const s = limit.retryAfter(key, windowMs);
  res.set('Retry-After', String(s));
  return res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil(s / 60)} min.` });
};

// ── POST /auth/register ───────────────────────────────────────────────────────
router.post('/register', async (req, res) => {
  try {
    const ipKey = `signup:${limit.clientIp(req)}`;
    if (limit.count(ipKey, HOUR) >= SIGNUPS_PER_IP) return tooMany(res, ipKey, HOUR);

    const { username, email, password: pw } = req.body || {};

    if (typeof username !== 'string' || typeof email !== 'string' || typeof pw !== 'string' || !username || !email || !pw)
      return res.status(400).json({ error: 'username, email and password are required' });

    if (!USERNAME_RE.test(username))
      return res.status(400).json({ error: 'Username must be 3–20 characters: letters, numbers and _ only' });

    if (email.length > 254 || !EMAIL_RE.test(email))
      return res.status(400).json({ error: 'That email doesn\'t look right' });

    if (pw.length < MIN_PASSWORD || pw.length > 200)
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });

    const existing = await query(
      'SELECT id FROM users WHERE username = $1 OR email = $2',
      [username, email]
    );
    if (existing.rows.length > 0)
      return res.status(409).json({ error: 'Username or email already taken' });

    const password_hash = await password.hash(pw);

    const result = await query(
      `INSERT INTO users (id, username, email, password_hash, cc_balance, a_balance)
       VALUES ($1, $2, $3, $4, 1000, 10)
       RETURNING id, username, cc_balance, a_balance, created_at`,
      [uuidv4(), username, email, password_hash]
    );

    const user = result.rows[0];
    limit.hit(ipKey, HOUR);

    // Seed provably fair nonce row for this user
    await query(
      'INSERT INTO provably_fair_nonces (user_id, nonce) VALUES ($1, 0)',
      [user.id]
    );

    const token = jwt.sign(
      { userId: user.id, username: user.username },
      process.env.JWT_SECRET,
      { expiresIn: JWT_EXPIRY }
    );

    return res.status(201).json({
      token,
      user: {
        id:         user.id,
        username:   user.username,
        cc_balance: user.cc_balance,
        a_balance:  user.a_balance,
      },
    });

  } catch (err) {
    console.error('[auth/register]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /auth/login ──────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  try {
    const { username, password: pw } = req.body || {};

    if (typeof username !== 'string' || typeof pw !== 'string' || !username || !pw || pw.length > 200)
      return res.status(400).json({ error: 'username and password are required' });

    // Two limits: per IP (spraying many accounts) and per account (guessing one password).
    const ipKey = `login:${limit.clientIp(req)}`, nameKey = `loginfail:${username.toLowerCase()}`;
    if (limit.hit(ipKey, MIN15) > LOGIN_TRIES_PER_IP) return tooMany(res, ipKey, MIN15);
    if (limit.count(nameKey, MIN15) >= LOGIN_FAILS_PER_NAME) return tooMany(res, nameKey, MIN15);

    const result = await query(
      'SELECT id, username, password_hash, cc_balance, a_balance, is_admin, banned_at, ban_reason FROM users WHERE username = $1',
      [username]
    );

    if (result.rows.length === 0) {
      limit.hit(nameKey, MIN15);
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const user = result.rows[0];
    const { ok: valid, rehash } = await password.verify(pw, user.password_hash);

    if (!valid) {
      limit.hit(nameKey, MIN15);
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    limit.reset(nameKey);

    if (user.banned_at)
      return res.status(403).json({ error: user.ban_reason ? `This account is banned: ${user.ban_reason}` : 'This account is banned' });

    // Old bcrypt hash → move it to scrypt now that we know the password.
    const newHash = rehash ? await password.hash(pw).catch(() => null) : null;
    if (newHash) await query('UPDATE users SET last_login_at = NOW(), password_hash = $2 WHERE id = $1', [user.id, newHash]);
    else await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

    const token = jwt.sign(
      { userId: user.id, username: user.username },
      process.env.JWT_SECRET,
      { expiresIn: JWT_EXPIRY }
    );

    return res.json({
      token,
      user: {
        id:         user.id,
        username:   user.username,
        cc_balance: user.cc_balance,
        a_balance:  user.a_balance,
        is_admin:   !!user.is_admin,
      },
    });

  } catch (err) {
    console.error('[auth/login]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /auth/logout ─────────────────────────────────────────────────────────
// JWT is stateless — real logout is handled client-side by deleting the token.
router.post('/logout', (_req, res) => res.json({ ok: true }));

// ── GET /auth/me ──────────────────────────────────────────────────────────────
router.get('/me', requireAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, username, email, cc_balance, a_balance, created_at, last_login_at, is_admin
       FROM users WHERE id = $1`,
      [req.user.userId]
    );

    if (result.rows.length === 0)
      return res.status(404).json({ error: 'User not found' });

    return res.json({ user: result.rows[0] });

  } catch (err) {
    console.error('[auth/me]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
