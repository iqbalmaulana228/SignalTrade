ALTER TABLE paper_accounts
  ADD COLUMN IF NOT EXISTS selected_pairs JSONB NOT NULL DEFAULT '["BTCIDR"]'::jsonb,
  ADD COLUMN IF NOT EXISTS active_trades JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS pair_states JSONB NOT NULL DEFAULT '{}'::jsonb;

UPDATE paper_accounts
SET selected_pairs = CASE
      WHEN selected_pairs IS NULL OR selected_pairs = '["BTCIDR"]'::jsonb THEN
        CASE pair
          WHEN 'BTCIDR' THEN '["BTCIDR","ETHIDR","SOLIDR","XRPIDR"]'::jsonb
          WHEN 'ETHIDR' THEN '["ETHIDR","BTCIDR","SOLIDR","XRPIDR"]'::jsonb
          WHEN 'SOLIDR' THEN '["SOLIDR","BTCIDR","ETHIDR","XRPIDR"]'::jsonb
          ELSE jsonb_build_array(pair, 'BTCIDR', 'ETHIDR', 'SOLIDR')
        END
      ELSE selected_pairs
    END,
    active_trades = CASE
      WHEN active_trade IS NULL THEN COALESCE(active_trades, '[]'::jsonb)
      WHEN jsonb_typeof(active_trades) = 'array' AND jsonb_array_length(active_trades) > 0
        THEN active_trades
      ELSE jsonb_build_array(active_trade)
    END,
    pair_states = COALESCE(pair_states, '{}'::jsonb) ||
      jsonb_build_object(
        pair,
        jsonb_build_object(
          'last_processed_candle', last_processed_candle,
          'last_tick_sequence', last_tick_sequence,
          'last_tick_at', last_tick_at,
          'last_tick_price', last_tick_price
        )
      )
WHERE id = 1;