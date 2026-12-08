ALTER TABLE paper_accounts
  ADD COLUMN IF NOT EXISTS last_tick_sequence BIGINT,
  ADD COLUMN IF NOT EXISTS last_tick_at BIGINT,
  ADD COLUMN IF NOT EXISTS last_tick_price NUMERIC(24,8);
