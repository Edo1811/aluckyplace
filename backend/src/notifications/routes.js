const router = require('express').Router();
const { query } = require('../db');
const { requireAuth } = require('../auth/middleware');
const { sweep, shape } = require('./index');

// ── GET /notifications ─────────────────────────────────────────────────────────
// Latest 60 + unread count. Survey rows come with their options and your vote.
router.get('/', requireAuth, async (req, res) => {
  try {
    const { userId } = req.user;
    await sweep(userId);
    const r = await query(
      `SELECT n.id, n.type, n.title, n.text, n.data, n.created_at, n.read_at,
              s.options AS survey_options, s.closed_at AS survey_closed, v.choice AS my_vote
       FROM notifications n
       LEFT JOIN surveys s      ON n.type = 'survey' AND s.id = (n.data->>'survey_id')::bigint
       LEFT JOIN survey_votes v ON v.survey_id = s.id AND v.user_id = n.user_id
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
       LIMIT 60`,
      [userId]
    );
    const items = r.rows.map((row) => {
      const n = shape(row);
      if (row.type === 'survey') {
        n.survey = { options: row.survey_options || [], closed: !!row.survey_closed, my_vote: row.my_vote ?? null };
      }
      return n;
    });
    const unread = items.filter((n) => !n.read_at).length;
    res.json({ items, unread });
  } catch (e) {
    console.error('[notifications/list]', e.message);
    res.status(500).json({ error: 'Failed to load notifications' });
  }
});

// ── POST /notifications/read ───────────────────────────────────────────────────
// Opening the inbox marks everything read; the 1-day delete timer starts now.
router.post('/read', requireAuth, async (req, res) => {
  try {
    const r = await query(
      `UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL RETURNING id`,
      [req.user.userId]
    );
    res.json({ marked: r.rowCount });
  } catch (e) {
    console.error('[notifications/read]', e.message);
    res.status(500).json({ error: 'Failed to mark as read' });
  }
});

// ── POST /notifications/:id/vote ───────────────────────────────────────────────
// Body: { choice: 0 | 1 }. One vote per player per survey, can't be changed.
router.post('/:id/vote', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id), choice = Number(req.body?.choice);
    if (!Number.isSafeInteger(id) || !Number.isInteger(choice)) return res.status(400).json({ error: 'Invalid vote' });

    const r = await query(
      `SELECT s.id, s.options, s.closed_at FROM notifications n
       JOIN surveys s ON s.id = (n.data->>'survey_id')::bigint
       WHERE n.id = $1 AND n.user_id = $2 AND n.type = 'survey'`,
      [id, req.user.userId]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Survey not found' });
    const s = r.rows[0];
    if (s.closed_at) return res.status(400).json({ error: 'This survey is closed' });
    if (choice < 0 || choice >= (s.options || []).length) return res.status(400).json({ error: 'Invalid option' });

    await query(
      `INSERT INTO survey_votes (survey_id, user_id, choice) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [s.id, req.user.userId, choice]
    );
    const v = await query(`SELECT choice FROM survey_votes WHERE survey_id = $1 AND user_id = $2`, [s.id, req.user.userId]);
    res.json({ my_vote: v.rows[0].choice });
  } catch (e) {
    console.error('[notifications/vote]', e.message);
    res.status(500).json({ error: 'Failed to vote' });
  }
});

module.exports = router;
