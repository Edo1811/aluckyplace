-- ============================================================
-- 008 — performance indexes + open stakes
-- Applied automatically at boot by ensureSchema() in src/index.js;
-- kept here as the record of what changed.
-- ============================================================

-- Stakes taken for rounds that haven't settled yet. Whatever is left in here at
-- boot belongs to a round the previous process never finished → refunded.
CREATE TABLE IF NOT EXISTS open_stakes (
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game       VARCHAR(20) NOT NULL,          -- crash | mines | blackjack | pvp
  amount     BIGINT      NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, game)
);

-- top-10 check on every game + leaderboard
CREATE INDEX IF NOT EXISTS idx_users_cc_balance       ON users (cc_balance DESC);
-- balance milestone lookups
CREATE INDEX IF NOT EXISTS idx_hall_of_fame_user_trig ON hall_of_fame (user_id, trigger);
-- per-game counts (crash rounds, blackjack wins)
CREATE INDEX IF NOT EXISTS idx_game_results_user_game ON game_results (user_id, game);
-- donation counts (Donator / Generous)
CREATE INDEX IF NOT EXISTS idx_donations_sender       ON donations (sender_id);
CREATE INDEX IF NOT EXISTS idx_donations_receiver     ON donations (receiver_id);
