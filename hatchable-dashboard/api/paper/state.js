import { db } from "hatchable";

export const access = "admin";
export const methods = ["GET"];

function n(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function unpack(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

export default async function (req, res) {
  const accountResult = await db.query("SELECT * FROM paper_accounts WHERE id = 1");
  const account = accountResult.rows[0];
  if (!account) {
    return res.status(503).json({ error: "Paper account belum terinisialisasi." });
  }

  const tradeResult = await db.query(
    "SELECT id, pair, interval, strategy, signal_time, entry_time, exit_time, entry_price, exit_price_avg, quantity, stop_loss, tp1, tp2, cost_idr, proceeds_idr, buy_fee_idr, sell_fee_idr, total_fees_idr, pnl_idr, pnl_pct, exit_reason, exits FROM paper_trades ORDER BY exit_candle DESC LIMIT 100"
  );
  const aggregateResult = await db.query(
    "SELECT COUNT(*)::int AS trades, COUNT(*) FILTER (WHERE pnl_idr > 0)::int AS wins, COUNT(*) FILTER (WHERE pnl_idr <= 0)::int AS losses, COALESCE(SUM(pnl_idr), 0) AS net_pnl, COALESCE(SUM(pnl_idr) FILTER (WHERE pnl_idr > 0), 0) AS gross_wins, ABS(COALESCE(SUM(pnl_idr) FILTER (WHERE pnl_idr < 0), 0)) AS gross_losses FROM paper_trades"
  );
  const aggregate = aggregateResult.rows[0] || {};
  const tradeCount = n(aggregate.trades);
  const grossLosses = n(aggregate.gross_losses);
  const activeTrades = unpack(account.active_trades, null) ||
    (unpack(account.active_trade, null) ? [unpack(account.active_trade, null)] : []);
  const selectedPairs = unpack(account.selected_pairs, [account.pair]);
  const pairStates = unpack(account.pair_states, {});

  return res.json({
    account: {
      enabled: Boolean(account.enabled),
      pair: account.pair,
      selected_pairs: Array.isArray(selectedPairs) ? selectedPairs.slice(0, 4) : [account.pair],
      interval: account.interval,
      strategy: account.strategy,
      starting_cash_idr: n(account.starting_cash_idr),
      cash_balance_idr: n(account.cash_balance_idr),
      trade_size_idr: n(account.trade_size_idr),
      fee_buy_pct: n(account.fee_buy_pct),
      fee_sell_pct: n(account.fee_sell_pct),
      slippage_pct: n(account.slippage_pct),
      realized_pnl_idr: n(account.realized_pnl_idr),
      last_processed_candle: account.last_processed_candle === null ? null : n(account.last_processed_candle),
      last_scan_at: account.last_scan_at,
      last_tick_sequence: account.last_tick_sequence === null ? null : n(account.last_tick_sequence),
      last_tick_at: account.last_tick_at === null ? null : n(account.last_tick_at),
      last_tick_price: account.last_tick_price === null ? null : n(account.last_tick_price),
      last_error: account.last_error,
      active_trade: activeTrades[0] || null,
      active_trades: Array.isArray(activeTrades) ? activeTrades : [],
      pair_states: pairStates && typeof pairStates === "object" ? pairStates : {},
    },
    metrics: {
      closed_trades: tradeCount,
      wins: n(aggregate.wins),
      losses: n(aggregate.losses),
      win_rate: tradeCount ? n(aggregate.wins) / tradeCount * 100 : null,
      realized_pnl_idr: n(aggregate.net_pnl),
      profit_factor: grossLosses > 0 ? n(aggregate.gross_wins) / grossLosses : null,
      return_on_starting_cash_pct: account.starting_cash_idr > 0
        ? n(aggregate.net_pnl) / n(account.starting_cash_idr) * 100
        : 0,
    },
    trades: tradeResult.rows.map((trade) => ({
      ...trade,
      id: n(trade.id),
      entry_price: n(trade.entry_price),
      exit_price_avg: n(trade.exit_price_avg),
      quantity: n(trade.quantity),
      stop_loss: n(trade.stop_loss),
      tp1: n(trade.tp1),
      tp2: n(trade.tp2),
      cost_idr: n(trade.cost_idr),
      proceeds_idr: n(trade.proceeds_idr),
      buy_fee_idr: n(trade.buy_fee_idr),
      sell_fee_idr: n(trade.sell_fee_idr),
      total_fees_idr: n(trade.total_fees_idr),
      pnl_idr: n(trade.pnl_idr),
      pnl_pct: n(trade.pnl_pct),
    })),
  });
}