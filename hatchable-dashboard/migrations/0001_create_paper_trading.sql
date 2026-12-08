CREATE TABLE paper_accounts (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  pair TEXT NOT NULL DEFAULT 'BTCIDR',
  interval TEXT NOT NULL DEFAULT '5m',
  strategy TEXT NOT NULL DEFAULT 'baseline',
  starting_cash_idr NUMERIC(24,8) NOT NULL DEFAULT 10000000,
  cash_balance_idr NUMERIC(24,8) NOT NULL DEFAULT 10000000,
  trade_size_idr NUMERIC(24,8) NOT NULL DEFAULT 1000000,
  fee_buy_pct NUMERIC(8,4) NOT NULL DEFAULT 0.1,
  fee_sell_pct NUMERIC(8,4) NOT NULL DEFAULT 0.1,
  slippage_pct NUMERIC(8,4) NOT NULL DEFAULT 0.05,
  realized_pnl_idr NUMERIC(24,8) NOT NULL DEFAULT 0,
  last_processed_candle BIGINT,
  active_trade JSONB,
  last_scan_at TIMESTAMPTZ,
  last_error TEXT,
  scan_lock_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT paper_cash_nonnegative CHECK (cash_balance_idr >= 0),
  CONSTRAINT paper_starting_cash_positive CHECK (starting_cash_idr > 0),
  CONSTRAINT paper_trade_size_positive CHECK (trade_size_idr > 0)
);

INSERT INTO paper_accounts (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE paper_trades (
  id BIGSERIAL PRIMARY KEY,
  pair TEXT NOT NULL,
  interval TEXT NOT NULL,
  strategy TEXT NOT NULL,
  signal_candle BIGINT NOT NULL,
  entry_candle BIGINT NOT NULL,
  exit_candle BIGINT NOT NULL,
  signal_time TIMESTAMPTZ NOT NULL,
  entry_time TIMESTAMPTZ NOT NULL,
  exit_time TIMESTAMPTZ NOT NULL,
  entry_price NUMERIC(24,8) NOT NULL,
  exit_price_avg NUMERIC(24,8) NOT NULL,
  quantity NUMERIC(30,12) NOT NULL,
  stop_loss NUMERIC(24,8) NOT NULL,
  tp1 NUMERIC(24,8) NOT NULL,
  tp2 NUMERIC(24,8) NOT NULL,
  cost_idr NUMERIC(24,8) NOT NULL,
  proceeds_idr NUMERIC(24,8) NOT NULL,
  buy_fee_idr NUMERIC(24,8) NOT NULL,
  sell_fee_idr NUMERIC(24,8) NOT NULL,
  total_fees_idr NUMERIC(24,8) NOT NULL,
  pnl_idr NUMERIC(24,8) NOT NULL,
  pnl_pct NUMERIC(12,6) NOT NULL,
  exit_reason TEXT NOT NULL,
  exits JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_paper_trades_closed_at ON paper_trades (closed_at DESC);
CREATE INDEX idx_paper_trades_pair_interval ON paper_trades (pair, interval, closed_at DESC);