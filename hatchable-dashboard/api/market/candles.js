import { fetchIndodaxCandles, fetchIndodaxPairs, TIMEFRAMES } from "lib/indodax-market.js";

export const access = "public";
export const methods = ["GET"];

export default async function (req, res) {
  const pair = String(req.query.pair || "BTCIDR").trim().toUpperCase();
  const interval = String(req.query.interval || "5m").trim().toLowerCase();
  const limit = Number.parseInt(req.query.limit || "160", 10);

  if (!/^[A-Z0-9]+IDR$/.test(pair)) {
    return res.status(400).json({ error: "Hanya market IDR yang didukung." });
  }
  if (!TIMEFRAMES[interval]) {
    return res.status(400).json({ error: "Timeframe tidak didukung." });
  }
  if (!Number.isInteger(limit) || limit < 30 || limit > 300) {
    return res.status(400).json({ error: "Jumlah candle harus antara 30 dan 300." });
  }

  const days = Math.max(1, Math.ceil(limit * TIMEFRAMES[interval].seconds / 86400));
  try {
    const availablePairs = await fetchIndodaxPairs();
    if (!availablePairs.some((item) => item.symbol === pair)) {
      return res.status(404).json({ error: "Market IDR tidak ditemukan atau sedang maintenance di Indodax." });
    }
    const result = await fetchIndodaxCandles(pair, interval, days);
    const candles = result.candles.slice(-limit);
    res.setHeader("Cache-Control", "public, max-age=5");
    return res.json({
      exchange: "Indodax",
      pair,
      interval,
      updated_at: new Date().toISOString(),
      candles,
    });
  } catch (error) {
    console.error("Market candles failed", String(error?.message || error));
    return res.status(502).json({ error: error.message || "Gagal mengambil candle dari Indodax." });
  }
}