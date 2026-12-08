import { fetchIndodaxCandles, fetchIndodaxPairs, TIMEFRAMES } from "lib/indodax-market.js";
import { runBacktest } from "lib/backtest-engine.js";
import { runStructuredBacktest } from "lib/structured-strategy.js";

export const access = "public";
export const methods = ["POST"];

const STRUCTURED_INTERVALS = new Set(["5m", "15m", "30m"]);

export default async function (req, res) {
  const body = req.body || {};
  const pair = String(body.pair || "BTCIDR").trim().toUpperCase();
  const interval = String(body.interval || "5m").trim().toLowerCase();
  const days = Number(body.days ?? 7);
  const strategy = String(body.strategy || "baseline").trim().toLowerCase();
  const feeBuyPercent = Number(body.fee_buy_pct ?? 0.1);
  const feeSellPercent = Number(body.fee_sell_pct ?? 0.1);
  const slippagePercent = Number(body.slippage_pct ?? 0.05);

  if (!/^[A-Z0-9]+IDR$/.test(pair)) {
    return res.status(400).json({ error: "Pair IDR tidak valid." });
  }
  if (!["baseline", "ema200_macd_structured"].includes(strategy)) {
    return res.status(400).json({ error: "Strategi backtest tidak dikenal." });
  }
  if (!TIMEFRAMES[interval]) {
    return res.status(400).json({ error: "Timeframe tidak didukung." });
  }
  if (strategy === "ema200_macd_structured" && !STRUCTURED_INTERVALS.has(interval)) {
    return res.status(400).json({ error: "Structured EMA200 + MACD hanya mendukung timeframe 5m, 15m, dan 30m." });
  }
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return res.status(400).json({ error: "Periode backtest harus antara 1 dan 90 hari." });
  }
  if (![feeBuyPercent, feeSellPercent, slippagePercent].every(Number.isFinite) ||
      feeBuyPercent < 0 || feeBuyPercent > 5 ||
      feeSellPercent < 0 || feeSellPercent > 5 ||
      slippagePercent < 0 || slippagePercent > 5) {
    return res.status(400).json({ error: "Fee beli/jual dan slippage harus berada antara 0% dan 5%." });
  }

  try {
    const availablePairs = await fetchIndodaxPairs();
    if (!availablePairs.some((item) => item.symbol === pair)) {
      return res.status(400).json({ error: "Market tidak aktif atau tidak tersedia di Indodax." });
    }

    const market = await fetchIndodaxCandles(pair, interval, days);
    const costModel = {
      fee_buy_pct: feeBuyPercent,
      fee_sell_pct: feeSellPercent,
      slippage_pct: slippagePercent,
    };

    let result;
    let higherMarket = null;
    if (strategy === "ema200_macd_structured") {
      higherMarket = await fetchIndodaxCandles(pair, "4h", 90);
      const now = Math.floor(Date.now() / 1000);
      const executionBars = market.candles.filter((bar) => bar.time + TIMEFRAMES[interval].seconds <= now);
      const higherBars = higherMarket.candles.filter((bar) => bar.time + 4 * 60 * 60 <= now);
      result = runStructuredBacktest(
        pair,
        executionBars,
        higherBars,
        feeBuyPercent / 100,
        feeSellPercent / 100,
        slippagePercent / 100,
        TIMEFRAMES[interval].seconds
      );
    } else {
      result = runBacktest(
        pair,
        market.candles,
        feeBuyPercent / 100,
        feeSellPercent / 100,
        { slippagePct: slippagePercent / 100 }
      );
    }

    if (result.error) {
      return res.status(422).json({
        error: result.error,
        bars_tested: result.bars_tested,
        higher_bars_tested: result.higher_bars_tested,
      });
    }

    const timeframeSeconds = TIMEFRAMES[interval].seconds;
    const executionCandles = strategy === "ema200_macd_structured"
      ? market.candles.filter((bar) => bar.time + TIMEFRAMES[interval].seconds <= Math.floor(Date.now() / 1000))
      : market.candles;
    const firstCandleTime = executionCandles[0]?.time;
    const lastCandleTime = executionCandles[executionCandles.length - 1]?.time;
    const actualDays = Number.isFinite(firstCandleTime) && Number.isFinite(lastCandleTime)
      ? Math.max(0, (lastCandleTime + timeframeSeconds - firstCandleTime) / 86400)
      : 0;
    const firstHigherTime = higherMarket?.candles?.[0]?.time;
    const lastHigherTime = higherMarket?.candles?.[higherMarket.candles.length - 1]?.time;
    const actualHigherDays = Number.isFinite(firstHigherTime) && Number.isFinite(lastHigherTime)
      ? Math.max(0, (lastHigherTime + 4 * 60 * 60 - firstHigherTime) / 86400)
      : null;

    return res.json({
      exchange: "Indodax",
      pair,
      interval,
      strategy,
      strategy_name: strategy === "ema200_macd_structured"
        ? "Structured EMA 200 4H + MACD 12/26/9"
        : "Baseline EMA 9/21 + RSI + Volume",
      requested_days: days,
      effective_days: Number(actualDays.toFixed(2)),
      provider_reported_days: market.days,
      data_start: market.start,
      data_end: market.end,
      higher_timeframe_days: actualHigherDays === null ? null : Number(actualHigherDays.toFixed(2)),
      higher_timeframe_provider_days: higherMarket?.days ?? null,
      higher_bars_tested: result.higher_bars_tested ?? null,
      generated_at: new Date().toISOString(),
      cost_model: costModel,
      ...result,
    });
  } catch (error) {
    console.error("Backtest failed", String(error?.message || error));
    return res.status(502).json({ error: error.message || "Backtest gagal mengambil market data." });
  }
}
