const router      = require('express').Router();
const { requireAuth } = require('../auth/middleware');
const { query }   = require('../db');
const dice        = require('./dice');
const slots       = require('./slots');
const roulette    = require('./roulette');
const plinko      = require('./plinko');
const limit       = require('../auth/rateLimit');

// Per-user limit on every /games/* route — fits plinko x10 and autoplay, stops
// scripts from hammering the box (each game is a full DB transaction).
const BURST = 12, BURST_MS = 2000, PER_MIN = 300, MIN = 60 * 1000;
function gameLimit(req, res, next) {
  const id = req.user.userId;
  const burstKey = `games:burst:${id}`, minKey = `games:min:${id}`;
  if (limit.count(burstKey, BURST_MS) >= BURST || limit.count(minKey, MIN) >= PER_MIN) {
    const s = Math.max(limit.retryAfter(burstKey, BURST_MS), 1);
    res.set('Retry-After', String(s));
    return res.status(429).json({ error: 'Slow down a little' });
  }
  limit.hit(burstKey, BURST_MS);
  limit.hit(minKey, MIN);
  next();
}
const guard = [requireAuth, gameLimit];

// ── GET /games/history ────────────────────────────────────────────────────────
router.get('/history', guard, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit)  || 20, 50);
    const offset = Math.max(parseInt(req.query.offset) || 0,  0);
    const result = await query(
      `SELECT id, game, bet_amount, payout_amount, net, server_hash, nonce, extra, created_at
       FROM game_results WHERE user_id = $1
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [req.user.userId, limit, offset]
    );
    return res.json({ results: result.rows, limit, offset });
  } catch (e) {
    console.error('[games/history]', e.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /games/dice/roll ─────────────────────────────────────────────────────
router.post('/dice/roll', guard, async (req, res) => {
  try {
    const { amount, direction, threshold } = req.body;
    const result = await dice.roll(req.user.userId, amount, direction, threshold);
    return res.json(result);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

// ── POST /games/slots/spin ────────────────────────────────────────────────────
router.post('/slots/spin', guard, async (req, res) => {
  try {
    const result = await slots.spin(req.user.userId, req.body.amount);
    return res.json(result);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

// ── POST /games/roulette/spin ─────────────────────────────────────────────────
router.post('/roulette/spin', guard, async (req, res) => {
  try {
    const result = await roulette.spin(req.user.userId, req.body.bets);
    return res.json(result);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

// ── GET /games/roulette/recent ────────────────────────────────────────────────
// Last 100 numbers spun on the site, newest first — no user info.
router.get('/roulette/recent', guard, async (_req, res) => {
  try {
    return res.json({ numbers: await roulette.getRecent() });
  } catch (e) {
    console.error('[roulette/recent]', e.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /games/plinko/drop ───────────────────────────────────────────────────
router.post('/plinko/drop', guard, async (req, res) => {
  try {
    const { amount, rows, risk } = req.body;
    const result = await plinko.drop(req.user.userId, amount, rows ?? 12, risk ?? 'high');
    return res.json(result);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

module.exports = router;
