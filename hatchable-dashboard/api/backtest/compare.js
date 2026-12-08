import { fetchIndodaxCandles, PAIRS, TIMEFRAMES } from "lib/indodax-market.js";
import { runBacktest } from "lib/backtest-engine.js";

export const access = "public";
export const methods = ["POST"];

const VARIANTS = [
  {
    id: "baseline",
    name: "Baseline",
    description: "EMA 9/21 + RSI 40–70 + volume 1.5× MA20",
    options: { trendFilter: "none" },
  },
  {
    id: "ema200",
    name: "EMA 200",
    description: "Baseline + harga di atas EMA 200 yang sedang naik",
    options: { trendFilter: "ema200" },
  },
  {
    id: "ema200_adx",
    name: "EMA 200 + ADX",
    description: "EMA 200 naik + ADX 14 minimal 20",
    options: { trendFilter: "ema200_adx", adxMin: 20 },
  },
];

export default async function (req, res) {
  const body = req.body || {};
  const pair = String(body.pair || "BTCIDR").trim().toUpperCase();
  const interval = String(body.interval || "5m").trim().toLowerCase();
  const days = Number(body.days ?? 30);
  const feeBuyPercent = Number(body.fee_buy_pct ?? 0);
  const feeSellPercent = Number(body.fee_sell_pct ?? 0);

  if (!PAIRS.has(pair)) {
    return res.status(400).json({ error: "Pair belum tersedia di preview SignalTrade." });
  }
  if (!TIMEFRAMES[interval]) {
    return res.status(400).json({ error: "Timeframe tidak didukung." });
  }
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return res.status(400).json({ error: "Periode backtest harus antara 1 dan 90 hari." });
  }
  if (
    !Number.isFinite(feeBuyPercent) || !Number.isFinite(feeSellPercent) ||
    feeBuyPercent < 0 || feeBuyPercent > 5 ||
    feeSellPercent < 0 || feeSellPercent > 5
  ) {
    return res.status(400).json({ error: "Fee beli/jual harus antara 0% dan 5%." });
  }

  try {
    const market = await fetchIndodaxCandles(pair, interval, days);
    const variants = VARIANTS.map((variant) => {
      const result = runBacktest(
        pair,
        market.candles,
        feeBuyPercent / 100,
        feeSellPercent / 100,
        variant.options
      );
      return {
        id: variant.id,
        name: variant.name,
        description: variant.description,
        total_trades: result.total_trades ?? 0,
        signals_generated: result.signals_generated ?? 0,
        metrics: result.metrics ?? null,
        settings: result.settings ?? null,
        open_position: Boolean(result.open_position),
        pending_entry: Boolean(result.pending_entry),
        error: result.error || null,
      };
    });

    const failed = variants.find((variant) => variant.error);
    if (failed) {
      return res.status(422).json({
        error: failed.error,
        bars_tested: market.candles.length,
      });
    }

    return res.json({
      exchange: "Indodax",
      pair,
      interval,
      requested_days: days,
      effective_days: market.days,
      data_start: market.start,
      data_end: market.end,
      bars_tested: market.candles.length,
      generated_at: new Date().toISOString(),
      fee_buy_pct: feeBuyPercent,
      fee_sell_pct: feeSellPercent,
      variants,
    });
  } catch (error) {
    console.error("Strategy comparison failed", String(error?.message || error));
    return res.status(502).json({
      error: error.message || "Perbandingan strategi gagal mengambil market data.",
    });
  }
}