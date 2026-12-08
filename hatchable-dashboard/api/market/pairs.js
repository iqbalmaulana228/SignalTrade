import { fetchIndodaxPairs } from "lib/indodax-market.js";

export const access = "public";
export const methods = ["GET"];

export default async function (req, res) {
  try {
    const pairs = await fetchIndodaxPairs();
    let tickers = {};

    try {
      const summaryResponse = await fetch("https://indodax.com/api/summaries", {
        headers: { accept: "application/json" },
        timeout_ms: 10000,
      });
      if (summaryResponse.ok) {
        const summary = await summaryResponse.json();
        tickers = summary?.tickers || {};
      }
    } catch (summaryError) {
      console.warn("Indodax summaries unavailable; pair list will use alphabetical fallback.", String(summaryError?.message || summaryError));
    }

    const result = pairs.map((pair) => {
      const ticker = tickers[pair.ticker_id] || {};
      return {
        pair: pair.symbol,
        id: pair.id,
        coin: pair.coin,
        name: String(ticker.name || pair.name || pair.coin),
        ticker_id: pair.ticker_id,
        last: Number(ticker.last || 0),
        volume_idr: Number(ticker.vol_idr || 0),
        min_order_idr: pair.min_order_idr,
        min_quantity: pair.min_quantity,
        price_precision: pair.price_precision,
        logo: pair.logo,
      };
    }).sort((a, b) => b.volume_idr - a.volume_idr || a.coin.localeCompare(b.coin));

    res.setHeader("Cache-Control", "public, max-age=20, stale-while-revalidate=60");
    return res.json({
      exchange: "Indodax",
      quote_currency: "IDR",
      total: result.length,
      updated_at: new Date().toISOString(),
      sort: "24h_idr_volume_desc",
      pairs: result,
    });
  } catch (error) {
    console.error("Indodax market pair list failed", String(error?.message || error));
    return res.status(502).json({ error: error.message || "Daftar market Indodax gagal dimuat." });
  }
}