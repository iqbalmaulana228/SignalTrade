export const PAIRS = new Set(["BTCIDR", "ETHIDR", "SOLIDR"]);
const PAIR_CACHE_TTL_MS = 60_000;
let pairCache = [];
let pairCacheAt = 0;

export async function fetchIndodaxPairs() {
  if (pairCache.length && Date.now() - pairCacheAt < PAIR_CACHE_TTL_MS) {
    return pairCache;
  }

  try {
    const response = await fetch("https://indodax.com/api/pairs", {
      headers: { accept: "application/json" },
      timeout_ms: 12000,
    });
    if (!response.ok) throw new Error("Daftar market Indodax tidak tersedia.");
    const payload = await response.json();
    if (!Array.isArray(payload)) throw new Error("Format daftar market Indodax tidak valid.");

    const activeIdrPairs = payload
      .filter((item) =>
        item &&
        item.base_currency === "idr" &&
        /^[A-Z0-9]+IDR$/.test(String(item.symbol || "").toUpperCase()) &&
        item.id &&
        !Number(item.is_maintenance) &&
        !Number(item.is_market_suspended)
      )
      .map((item) => ({
        id: String(item.id).toLowerCase(),
        symbol: String(item.symbol).toUpperCase(),
        coin: String(item.traded_currency_unit || item.traded_currency || "").toUpperCase(),
        name: String(item.traded_currency_unit || item.traded_currency || "").toUpperCase(),
        ticker_id: String(item.ticker_id || ""),
        min_order_idr: Number(item.trade_min_base_currency || 0),
        min_quantity: Number(item.trade_min_traded_currency || 0),
        price_precision: Number(item.price_precision || item.pricescale || 0),
        logo: String(item.url_logo || ""),
      }))
      .filter((item) => item.coin && item.ticker_id);

    if (!activeIdrPairs.length) throw new Error("Tidak ada market IDR aktif yang ditemukan.");
    pairCache = activeIdrPairs;
    pairCacheAt = Date.now();
    return pairCache;
  } catch (error) {
    if (pairCache.length) return pairCache;
    throw error;
  }
}

export const TIMEFRAMES = {
  "1m": { tf: "1", seconds: 60 },
  "5m": { tf: "1", seconds: 300, aggregate: true },
  "15m": { tf: "15", seconds: 900 },
  "30m": { tf: "30", seconds: 1800 },
  "1h": { tf: "60", seconds: 3600 },
  "4h": { tf: "240", seconds: 14400 },
  "1d": { tf: "1D", seconds: 86400 },
};

export function normalizeRows(payload) {
  if (!Array.isArray(payload)) return [];
  const byTime = new Map();
  for (const item of payload) {
    const bar = {
      time: Number(item.Time ?? item.time ?? item.t),
      open: Number(item.Open ?? item.open ?? item.o),
      high: Number(item.High ?? item.high ?? item.h),
      low: Number(item.Low ?? item.low ?? item.l),
      close: Number(item.Close ?? item.close ?? item.c),
      volume: Number(item.Volume ?? item.volume ?? item.v ?? 0),
    };
    if (
      !Number.isFinite(bar.time) ||
      !Number.isFinite(bar.open) ||
      !Number.isFinite(bar.high) ||
      !Number.isFinite(bar.low) ||
      !Number.isFinite(bar.close)
    ) continue;
    if (!Number.isFinite(bar.volume)) bar.volume = 0;
    byTime.set(bar.time, bar);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function aggregateFiveMinutes(rows) {
  const buckets = new Map();
  for (const row of rows) {
    const time = Math.floor(row.time / 300) * 300;
    const candle = buckets.get(time);
    if (!candle) {
      buckets.set(time, {
        time, open: row.open, high: row.high, low: row.low,
        close: row.close, volume: row.volume,
      });
      continue;
    }
    candle.high = Math.max(candle.high, row.high);
    candle.low = Math.min(candle.low, row.low);
    candle.close = row.close;
    candle.volume += row.volume;
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

export async function fetchIndodaxCandles(pair, interval, requestedDays) {
  const timeframe = TIMEFRAMES[interval];
  const availablePairs = await fetchIndodaxPairs();
  if (!availablePairs.some((item) => item.symbol === pair)) throw new Error("Market IDR tidak ditemukan atau sedang maintenance di Indodax.");
  if (!timeframe) throw new Error("Timeframe tidak didukung.");

  const sourceBarsPerDay = timeframe.aggregate ? 1440 : 86400 / timeframe.seconds;
  const maxSourceBars = 18000;
  const maxDays = Math.max(1, Math.floor(maxSourceBars / sourceBarsPerDay));
  const days = Math.min(requestedDays, maxDays, 90);
  const end = Math.floor(Date.now() / 1000);
  const sourceSeconds = timeframe.aggregate ? 60 : timeframe.seconds;
  const start = end - days * 86400 - sourceSeconds;

  // The exchange history endpoint silently caps long non-1m responses.
  // Split 15m/30m/1h requests into pages below the response ceiling.
  const pageDays = timeframe.aggregate || timeframe.tf === "1"
    ? days
    : Math.max(1, Math.floor(900 / sourceBarsPerDay));
  const pageSeconds = pageDays * 86400;
  const windows = [];
  for (let pageStart = start; pageStart < end; pageStart += pageSeconds) {
    windows.push({
      from: pageStart,
      to: Math.min(end, pageStart + pageSeconds),
    });
  }

  const byTime = new Map();
  for (let offset = 0; offset < windows.length; offset += 3) {
    const batch = windows.slice(offset, offset + 3);
    const payloads = await Promise.all(batch.map(async (window) => {
      const params = new URLSearchParams({
        from: String(window.from),
        to: String(window.to),
        tf: timeframe.tf,
        symbol: pair,
      });
      const response = await fetch(
        "https://indodax.com/tradingview/history_v2?" + params.toString(),
        { headers: { accept: "application/json" }, timeout_ms: 12000 }
      );
      if (!response.ok) {
        console.error("Indodax OHLC upstream status", response.status);
        throw new Error("Market data Indodax sedang tidak tersedia.");
      }
      return response.json();
    }));

    for (const payload of payloads) {
      for (const candle of normalizeRows(payload)) byTime.set(candle.time, candle);
    }
  }

  let candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (timeframe.aggregate) candles = aggregateFiveMinutes(candles);
  return {
    candles,
    days,
    start: candles.length ? candles[0].time : Math.floor(start / timeframe.seconds) * timeframe.seconds,
    end: candles.length ? candles[candles.length - 1].time : end,
  };
}