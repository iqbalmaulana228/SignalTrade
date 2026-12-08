const $ = (id) => document.getElementById(id);
const IDR = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const NUMBER = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 });
const PERCENT = (value) => Number.isFinite(Number(value))
  ? (Number(value) > 0 ? "+" : "") + Number(value).toFixed(2) + "%"
  : "—";
const DEFAULT_PAIRS = ["BTCIDR", "ETHIDR", "SOLIDR", "XRPIDR"];
const PAIR_SLOTS = ["paperPair1", "paperPair2", "paperPair3", "paperPair4"];
const INTERVALS = {
  "1m": "1 menit", "5m": "5 menit", "15m": "15 menit",
  "30m": "30 menit", "1h": "1 jam", "4h": "4 jam", "1d": "1 hari",
};
const INTERVAL_SECONDS = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800,
  "1h": 3600, "4h": 14400, "1d": 86400,
};
const STRATEGIES = {
  baseline: "Baseline",
  scalping: "Scalping",
  ema200: "EMA 200",
  ema200_adx: "EMA 200 + ADX 14 ≥ 20",
  ema200_macd_structured: "Structured · EMA 200 4H + MACD",
};
const INDODAX_WS_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE5NDY2MTg0MTV9.UR1lBM6Eqh0yWz-PVirw1uPCxe60FdchR8eNVdsskeo";

let currentState = null;
let marketPairs = [];
let marketBySymbol = new Map();
let marketById = new Map();
let chartStates = new Map();
let tickFeeds = new Map();
let tickSocket = null;
let reconnectTimer = null;
let pingTimer = null;
let reconnectAttempt = 0;
let tickQueue = [];
let tickQueueBusy = false;
let scanTimer = null;
let scanInFlight = false;
let formDirty = false;
let feedSequence = 0;

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function unpack(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function timestamp(value) {
  if (!value) return "—";
  const numeric = typeof value === "number" || /^\d{9,}$/.test(String(value));
  const date = numeric ? new Date(Number(value) * 1000) : new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(date) + " WIB";
}

function formatSignedIdr(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return (amount >= 0 ? "+" : "−") + IDR.format(Math.abs(amount));
}

function pairLabel(pair) {
  const item = marketBySymbol.get(String(pair || "").toUpperCase());
  return item ? item.coin + " / IDR" : String(pair || "—");
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || "Request gagal (" + response.status + ").");
    error.status = response.status;
    error.code = body.code || "";
    throw error;
  }
  return body;
}

function setStatus(message, state = "") {
  const element = $("paperStatus");
  element.textContent = message;
  element.className = "scan-status" + (state ? " " + state : "");
}

function setFeedStatus(message, state = "") {
  const text = $("chartFeedText");
  text.textContent = message;
  $("chartFeedBadge").className = "chart-live-badge " +
    (state === "connected" ? "connected" : state === "reconnecting" ? "reconnecting" : "");
  $("marketFeedStatus").textContent = message;
  $("marketFeedStatus").className = state === "connected" ? "feed-connected" :
    state === "reconnecting" ? "feed-reconnecting" : "feed-off";
}

async function loadMarketPairs() {
  const data = await requestJson("/api/market/pairs");
  if (!Array.isArray(data.pairs) || !data.pairs.length) throw new Error("Daftar market Indodax kosong.");
  marketPairs = data.pairs
    .filter((item) => /^[A-Z0-9]+IDR$/.test(String(item.pair || "")) && item.id)
    .map((item) => ({
      pair: String(item.pair).toUpperCase(),
      id: String(item.id).toLowerCase(),
      coin: String(item.coin || item.pair.replace(/IDR$/, "")).toUpperCase(),
      name: String(item.name || item.coin || item.pair.replace(/IDR$/, "")),
      volume_idr: num(item.volume_idr),
      last: num(item.last),
      min_order_idr: num(item.min_order_idr),
      logo: String(item.logo || ""),
    }));
  marketBySymbol = new Map(marketPairs.map((item) => [item.pair, item]));
  marketById = new Map(marketPairs.map((item) => [item.id, item]));
}

function pairOptions(selected) {
  const sorted = [...marketPairs].sort((a, b) =>
    Number(b.pair === selected) - Number(a.pair === selected) ||
    b.volume_idr - a.volume_idr || a.coin.localeCompare(b.coin)
  );
  return sorted;
}

function populatePairSelects(selectedPairs) {
  for (let index = 0; index < PAIR_SLOTS.length; index += 1) {
    const select = $(PAIR_SLOTS[index]);
    const selected = selectedPairs[index] || DEFAULT_PAIRS[index];
    select.replaceChildren();
    for (const item of pairOptions(selected)) {
      const option = document.createElement("option");
      option.value = item.pair;
      option.textContent = item.coin + " / IDR · " + (item.name || item.coin);
      select.appendChild(option);
    }
    if (marketBySymbol.has(selected)) select.value = selected;
  }
}

function selectedPairsFromForm() {
  return PAIR_SLOTS.map((id) => $(id).value).filter(Boolean);
}

function validateSelectedPairs(pairs) {
  if (pairs.length !== 4) return "Pilih tepat empat market IDR.";
  if (new Set(pairs).size !== 4) return "Setiap slot harus menggunakan pair yang berbeda.";
  if (pairs.some((pair) => !marketBySymbol.has(pair))) return "Satu atau lebih market sudah tidak aktif.";
  return "";
}

function configPayload() {
  const selectedPairs = selectedPairsFromForm();
  return {
    pair: selectedPairs[0],
    selected_pairs: selectedPairs,
    interval: $("paperInterval").value,
    strategy: $("paperStrategy").value,
    starting_cash_idr: Number($("paperStartingCash").value),
    trade_size_idr: Number($("paperTradeSize").value),
    fee_buy_pct: Number($("paperFeeBuy").value),
    fee_sell_pct: Number($("paperFeeSell").value),
    slippage_pct: Number($("paperSlippage").value),
  };
}

function fillConfig(account) {
  const chosen = Array.isArray(account.selected_pairs) ? account.selected_pairs.slice(0, 4) : [account.pair];
  const selected = [...chosen];
  for (const fallback of DEFAULT_PAIRS) {
    if (selected.length >= 4) break;
    if (!selected.includes(fallback)) selected.push(fallback);
  }
  for (const item of marketPairs) {
    if (selected.length >= 4) break;
    if (!selected.includes(item.pair)) selected.push(item.pair);
  }
  populatePairSelects(selected.slice(0, 4));
  $("paperInterval").value = account.interval;
  $("paperStrategy").value = account.strategy;
  $("paperStartingCash").value = account.starting_cash_idr;
  $("paperTradeSize").value = account.trade_size_idr;
  $("paperFeeBuy").value = account.fee_buy_pct;
  $("paperFeeSell").value = account.fee_sell_pct;
  $("paperSlippage").value = account.slippage_pct;
  updateStrategyControls();
  formDirty = false;
}

function configDiffers(account) {
  const values = configPayload();
  const currentPairs = Array.isArray(account.selected_pairs) ? account.selected_pairs : [account.pair];
  return values.selected_pairs.length !== currentPairs.length ||
    values.selected_pairs.some((pair, index) => pair !== currentPairs[index]) ||
    values.interval !== account.interval ||
    values.strategy !== account.strategy ||
    values.starting_cash_idr !== Number(account.starting_cash_idr) ||
    values.trade_size_idr !== Number(account.trade_size_idr) ||
    values.fee_buy_pct !== Number(account.fee_buy_pct) ||
    values.fee_sell_pct !== Number(account.fee_sell_pct) ||
    values.slippage_pct !== Number(account.slippage_pct);
}

function updateStrategyControls() {
  const strategy = $("paperStrategy").value;
  const scalping = strategy === "scalping";
  const structured = strategy === "ema200_macd_structured";
  const interval = $("paperInterval");
  for (const option of interval.options) {
    option.disabled = scalping
      ? !["1m", "5m"].includes(option.value)
      : structured && !["5m", "15m", "30m"].includes(option.value);
  }
  if (scalping && !["1m", "5m"].includes(interval.value)) interval.value = "1m";
  if (structured && !["5m", "15m", "30m"].includes(interval.value)) interval.value = "5m";
  const descriptions = {
    baseline: "Baseline: EMA 9/21, RSI 40–70, volume ≥ 1,5× rata-rata. Eksekusi berbasis candle tertutup.",
    scalping: "Scalping real-time: entry tick momentum, tren EMA 5/13, RSI 48–72, volume beli ≥55%. Tiap pair punya rolling tick window sendiri.",
    ema200: "EMA 200: baseline dengan filter harga di atas EMA 200 dan kemiringan EMA yang naik.",
    ema200_adx: "EMA 200 + ADX: filter tren utama ditambah ADX 14 minimal 20.",
    ema200_macd_structured: "Eksperimental: bias EMA 200 dari candle 4H yang sudah tutup; entry MACD 12/26/9 pada 5m/15m/30m. Maksimal tiga tranche sama nominal, hanya jika entry berikut lebih rendah. Target gabungan 0,25R untuk 1–2 tranche dan 0,5R setelah tranche ketiga; SL tetap di bawah EMA 200. Biaya dan slippage ikut dihitung.",
  };
  $("paperSetupNote").textContent = descriptions[strategy] +
    " Saldo digunakan bersama; satu posisi per pair, maksimal empat posisi aktif.";
}

function setFormDisabled(disabled) {
  for (const field of $("paperConfigForm").querySelectorAll("input, select")) field.disabled = disabled;
  $("savePaperConfig").disabled = disabled;
}

function emaValues(bars, period) {
  if (!bars.length) return [];
  const alpha = 2 / (period + 1);
  let value = Number(bars[0].close);
  const result = [{ time: bars[0].time, value }];
  for (let index = 1; index < bars.length; index += 1) {
    value = Number(bars[index].close) * alpha + value * (1 - alpha);
    result.push({ time: bars[index].time, value });
  }
  return result;
}

function averageTrueRange(bars, period = 14) {
  if (bars.length < period + 1) return null;
  const ranges = [];
  for (let index = bars.length - period; index < bars.length; index += 1) {
    const current = bars[index];
    const previous = bars[index - 1];
    ranges.push(Math.max(current.high - current.low,
      Math.abs(current.high - previous.close), Math.abs(current.low - previous.close)));
  }
  return ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
}

function rsiValue(bars, period = 14) {
  if (bars.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let index = bars.length - period; index < bars.length; index += 1) {
    const change = Number(bars[index].close) - Number(bars[index - 1].close);
    gains += Math.max(change, 0);
    losses += Math.max(-change, 0);
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function closedMarketContext(feed, price) {
  const bars = feed.chart?.bars || [];
  if (bars.length < 30) return null;
  const fast = emaValues(bars, 5).at(-1)?.value;
  const slow = emaValues(bars, 13).at(-1)?.value;
  const rsi = rsiValue(bars, 14);
  const atr = averageTrueRange(bars, 14);
  const lastClose = Number(bars[bars.length - 1]?.close);
  if (![fast, slow, rsi, atr, lastClose].every(Number.isFinite)) return null;
  if (!(fast > slow && lastClose > slow && price > fast && rsi >= 48 && rsi <= 72 && atr > 0 && atr < price * 0.03)) {
    return null;
  }
  return { ema_fast: fast, ema_slow: slow, rsi, atr };
}

function signalFromRecentTicks(feed, tick) {
  const ticks = feed.recentTicks;
  if (tick.side !== "buy" || ticks.length < 6) return null;
  const windowTicks = ticks.filter((item) => tick.timestamp - item.timestamp <= 15 &&
    tick.timestamp >= item.timestamp);
  if (windowTicks.length < 6) return null;
  const first = windowTicks[0];
  const last = windowTicks[windowTicks.length - 1];
  if (!(first.price > 0) || !(last.price > 0)) return null;
  const momentumPct = (last.price / first.price - 1) * 100;
  let positiveMoves = 0;
  let buyVolume = 0;
  let totalVolume = 0;
  for (let index = 0; index < windowTicks.length; index += 1) {
    const current = windowTicks[index];
    if (index > 0 && current.price > windowTicks[index - 1].price) positiveMoves += 1;
    const volume = Math.max(0, Number(current.baseVolume) || 0);
    totalVolume += volume;
    if (current.side === "buy") buyVolume += volume;
  }
  const buyVolumeShare = totalVolume > 0 ? buyVolume / totalVolume : 0;
  const context = closedMarketContext(feed, tick.price);
  if (!context || momentumPct < 0.025 || momentumPct > 2.5 ||
      positiveMoves < 3 || buyVolumeShare < 0.55) return null;
  return {
    momentum_pct: momentumPct,
    buy_volume_share: buyVolumeShare,
    ema_fast: context.ema_fast,
    ema_slow: context.ema_slow,
    rsi: context.rsi,
    atr: context.atr,
  };
}

function createChartCard(pair) {
  const item = marketBySymbol.get(pair);
  const card = document.createElement("article");
  card.className = "paper-chart-card";
  card.dataset.pair = pair;

  const head = document.createElement("div");
  head.className = "paper-chart-head";
  const title = document.createElement("div");
  title.className = "paper-chart-title";
  const name = document.createElement("strong");
  name.textContent = pairLabel(pair);
  const subtitle = document.createElement("small");
  subtitle.textContent = item?.name || pair;
  title.append(name, subtitle);

  const priceWrap = document.createElement("div");
  priceWrap.className = "paper-chart-price";
  const price = document.createElement("strong");
  price.className = "chart-current-price";
  price.textContent = "—";
  const change = document.createElement("small");
  change.className = "chart-change";
  change.textContent = "Waiting for trade";
  priceWrap.append(price, change);
  head.append(title, priceWrap);

  const stage = document.createElement("div");
  stage.className = "paper-chart-stage";
  const canvas = document.createElement("div");
  canvas.className = "paper-chart-canvas";
  canvas.id = "paper-chart-" + pair;
  const overlay = document.createElement("div");
  overlay.className = "paper-chart-overlay";
  overlay.textContent = "Memuat candle Indodax...";
  stage.append(canvas, overlay);

  const foot = document.createElement("div");
  foot.className = "paper-chart-foot";
  const feedStatus = document.createElement("span");
  feedStatus.className = "market-feed-state";
  feedStatus.textContent = "Connecting";
  const pnl = document.createElement("strong");
  pnl.className = "market-pnl";
  pnl.textContent = "P&L —";
  foot.append(feedStatus, pnl);

  card.append(head, stage, foot);
  $("paperChartGrid").appendChild(card);
  return { pair, card, canvas, overlay, price, change, feedStatus, pnl };
}

function createChart(pair, cardParts) {
  if (!window.LightweightCharts) throw new Error("Lightweight Charts library tidak tersedia.");
  const container = cardParts.canvas;
  const chart = LightweightCharts.createChart(container, {
    width: Math.max(260, container.clientWidth || 560),
    height: container.clientHeight || 260,
    layout: { background: { type: "solid", color: "#ffffff" }, textColor: "#64748b", fontFamily: "Arial, sans-serif", attributionLogo: false },
    grid: { vertLines: { color: "#f0f2f6" }, horzLines: { color: "#f0f2f6" } },
    rightPriceScale: { borderColor: "#e5e9f0", scaleMargins: { top: 0.14, bottom: 0.12 } },
    timeScale: { borderColor: "#e5e9f0", timeVisible: true, secondsVisible: false, rightOffset: 3 },
    crosshair: { mode: LightweightCharts.CrosshairMode?.Normal ?? 0 },
    localization: { priceFormatter: (value) => NUMBER.format(value) },
    handleScroll: { mouseWheel: true, pressedMouseMove: true },
    handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
  });
  const candles = chart.addSeries(LightweightCharts.CandlestickSeries, {
    upColor: "#16865d", downColor: "#d9485f", borderVisible: false,
    wickUpColor: "#16865d", wickDownColor: "#d9485f", priceLineVisible: false,
  });
  const emaFast = chart.addSeries(LightweightCharts.LineSeries, {
    color: "#140A9A", lineWidth: 2, title: "EMA 5", lastValueVisible: false, priceLineVisible: false,
  });
  const emaSlow = chart.addSeries(LightweightCharts.LineSeries, {
    color: "#d08a23", lineWidth: 2, title: "EMA 13", lastValueVisible: false, priceLineVisible: false,
  });
  const markers = LightweightCharts.createSeriesMarkers(candles, []);
  const state = {
    ...cardParts,
    chart, candles, emaFast, emaSlow, markers,
    interval: currentState?.account?.interval || "1m",
    bars: [], currentBar: null, recentTicks: [], priceLine: null, positionLines: [],
    historyRequest: 0, lastPrice: 0,
  };
  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect?.width && rect?.height) chart.applyOptions({ width: rect.width, height: rect.height });
    });
    observer.observe(container);
    state.resizeObserver = observer;
  }
  return state;
}

function removeChart(pair) {
  const state = chartStates.get(pair);
  if (!state) return;
  try { state.resizeObserver?.disconnect(); } catch {}
  try { state.chart.remove(); } catch {}
  state.card.remove();
  chartStates.delete(pair);
}

function ensureCharts(pairs) {
  $("paperChartGrid").querySelectorAll(".chart-loading-card").forEach((node) => node.remove());
  for (const [pair] of chartStates) {
    if (!pairs.includes(pair)) removeChart(pair);
  }
  const selectedInterval = currentState?.account?.interval || "1m";
  for (const pair of pairs) {
    if (!chartStates.has(pair)) {
      const parts = createChartCard(pair);
      chartStates.set(pair, createChart(pair, parts));
      loadChartHistory(pair);
    } else {
      const state = chartStates.get(pair);
      $("paperChartGrid").appendChild(state.card);
      if (state.interval !== selectedInterval) {
        state.interval = selectedInterval;
        state.historyRequest += 1;
        state.bars = [];
        state.currentBar = null;
        state.recentTicks = [];
        if (state.priceLine) {
          try { state.candles.removePriceLine(state.priceLine); } catch {}
        }
        state.priceLine = null;
        state.candles.setData([]);
        state.emaFast.setData([]);
        state.emaSlow.setData([]);
        loadChartHistory(pair);
      }
    }
  }
}

function chartEma(bars, period) {
  return emaValues(bars, period);
}

async function loadChartHistory(pair) {
  const state = chartStates.get(pair);
  if (!state) return;
  const requestId = ++state.historyRequest;
  const interval = state.interval || currentState?.account?.interval || "1m";
  state.overlay.hidden = false;
  state.overlay.textContent = "Memuat candle " + pairLabel(pair) + " · " + interval + "...";
  try {
    const data = await requestJson("/api/market/candles?pair=" + encodeURIComponent(pair) + "&interval=" + encodeURIComponent(interval) + "&limit=180");
    if (requestId !== state.historyRequest || !chartStates.has(pair)) return;
    const bars = Array.isArray(data.candles) ? data.candles.filter((bar) =>
      Number.isFinite(Number(bar.time)) && Number.isFinite(Number(bar.open)) &&
      Number.isFinite(Number(bar.high)) && Number.isFinite(Number(bar.low)) &&
      Number.isFinite(Number(bar.close))
    ) : [];
    state.bars = bars.slice(0, -1);
    state.currentBar = bars.length ? { ...bars[bars.length - 1] } : null;
    state.candles.setData(bars);
    state.emaFast.setData(chartEma(bars, 5));
    state.emaSlow.setData(chartEma(bars, 13));
    state.chart.timeScale().fitContent();
    state.overlay.hidden = bars.length > 0;
    if (!bars.length) state.overlay.textContent = "Belum ada candle historis pada market ini.";
    const last = state.currentBar;
    if (last) {
      state.lastPrice = Number(last.close);
      state.price.textContent = NUMBER.format(state.lastPrice);
      state.change.textContent = "Historical close · waiting for tick";
    }
    renderPositionOnChart(pair);
  } catch (error) {
    if (requestId !== state.historyRequest) return;
    state.overlay.hidden = false;
    state.overlay.textContent = "Chart " + pairLabel(pair) + " gagal dimuat: " + error.message;
  }
}

function updateChartFromTick(feed, tick) {
  const state = chartStates.get(tick.pair);
  if (!state) return;
  const intervalSeconds = INTERVAL_SECONDS[state.interval] || 60;
  const barTime = Math.floor(tick.timestamp / intervalSeconds) * intervalSeconds;
  if (state.currentBar && barTime < state.currentBar.time) return;
  const volume = Math.max(0, num(tick.baseVolume));
  if (!state.currentBar || barTime > state.currentBar.time) {
    if (state.currentBar) {
      state.bars.push(state.currentBar);
      if (state.bars.length > 240) state.bars = state.bars.slice(-240);
    }
    state.currentBar = { time: barTime, open: tick.price, high: tick.price, low: tick.price, close: tick.price, volume };
  } else {
    state.currentBar.high = Math.max(state.currentBar.high, tick.price);
    state.currentBar.low = Math.min(state.currentBar.low, tick.price);
    state.currentBar.close = tick.price;
    state.currentBar.volume = num(state.currentBar.volume) + volume;
  }

  const current = { ...state.currentBar };
  try {
    state.candles.update(current);
    const full = state.bars.concat(current);
    const fast = emaValues(full, 5).at(-1);
    const slow = emaValues(full, 13).at(-1);
    if (fast) state.emaFast.update(fast);
    if (slow) state.emaSlow.update(slow);
    if (!state.priceLine) {
      state.priceLine = state.candles.createPriceLine({
        price: tick.price, color: "#140A9A", lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle?.Solid ?? 0,
        axisLabelVisible: true, title: "LAST",
      });
    } else state.priceLine.applyOptions({ price: tick.price });
    state.overlay.hidden = true;
  } catch (error) {
    console.warn("Paper chart tick update failed", pairLabel(tick.pair), String(error?.message || error));
  }
  state.lastPrice = tick.price;
  const previousClose = state.bars[state.bars.length - 1]?.close;
  const change = previousClose > 0 ? (tick.price / previousClose - 1) * 100 : 0;
  state.price.textContent = NUMBER.format(tick.price);
  state.change.textContent = PERCENT(change) + " vs candle sebelumnya";
  state.change.className = "chart-change " + (change >= 0 ? "positive" : "negative");
  updateMarketCardPnl(tick.pair);
}

function positionPnl(active, price, account) {
  if (!active || active.status !== "open" || !(price > 0)) return null;
  const slippage = num(account?.slippage_pct);
  const feeSell = num(account?.fee_sell_pct);
  const liquidation = num(active.remaining_quantity) * price *
    (1 - slippage / 100) * (1 - feeSell / 100);
  return num(active.net_proceeds_idr) + liquidation - num(active.cost_idr);
}

function getActiveTrades() {
  return Array.isArray(currentState?.account?.active_trades)
    ? currentState.account.active_trades
    : currentState?.account?.active_trade ? [currentState.account.active_trade] : [];
}

function updateMarketCardPnl(pair) {
  const state = chartStates.get(pair);
  if (!state || !currentState) return;
  const active = getActiveTrades().find((item) => item.pair === pair);
  const pnl = positionPnl(active, state.lastPrice, currentState.account);
  state.pnl.textContent = pnl === null ? "P&L —" : "P&L " + formatSignedIdr(pnl);
  state.pnl.className = "market-pnl" + (pnl === null ? "" : pnl >= 0 ? " positive" : " negative");
}

function renderPositionOnChart(pair) {
  const state = chartStates.get(pair);
  if (!state) return;
  for (const line of state.positionLines) {
    try { state.candles.removePriceLine(line); } catch {}
  }
  state.positionLines = [];
  const active = getActiveTrades().find((item) => item.pair === pair);
  if (!active || active.status !== "open") return;
  const levels = [
    ["ENTRY", active.entry_price, "#140A9A", LightweightCharts.LineStyle?.Dashed ?? 2],
    [active.tp1_hit ? "BREAK EVEN" : "STOP", active.stop_loss, "#d9485f", LightweightCharts.LineStyle?.Dashed ?? 2],
    ["TP1", active.tp1, "#16865d", LightweightCharts.LineStyle?.Dotted ?? 1],
    ["TP2", active.tp2, "#16865d", LightweightCharts.LineStyle?.Dashed ?? 2],
  ];
  for (const [title, value, color, lineStyle] of levels) {
    if (!(Number(value) > 0)) continue;
    state.positionLines.push(state.candles.createPriceLine({
      price: Number(value), color, lineWidth: 1, lineStyle,
      axisLabelVisible: true, title,
    }));
  }
}

function buildMarkersForPair(pair) {
  const state = chartStates.get(pair);
  if (!state?.markers) return;
  const markers = [];
  const add = (value, position, color, shape, text) => {
    const epoch = typeof value === "number" ? value : Math.floor(new Date(value).getTime() / 1000);
    if (!Number.isFinite(epoch) || epoch <= 0) return;
    markers.push({
      time: Math.floor(epoch / 60) * 60,
      position, color, shape, text, size: 1,
    });
  };
  for (const trade of currentState?.trades || []) {
    if (trade.pair !== pair) continue;
    add(trade.entry_time, "belowBar", "#16865d", "arrowUp", "BUY");
    for (const exit of trade.exits || []) {
      add(exit.candle, "aboveBar", Number(exit.pnl_idr) >= 0 ? "#16865d" : "#d9485f",
        "arrowDown", String(exit.reason || "EXIT"));
    }
  }
  const active = getActiveTrades().find((item) => item.pair === pair);
  if (active) {
    if (active.entry_time || active.entry_candle) add(active.entry_time || active.entry_candle, "belowBar", "#16865d", "arrowUp", "BUY");
    for (const exit of active.exits || []) {
      add(exit.candle, "aboveBar", Number(exit.pnl_idr) >= 0 ? "#16865d" : "#d9485f",
        "arrowDown", String(exit.reason || "EXIT"));
    }
  }
  markers.sort((a, b) => a.time - b.time);
  try { state.markers.setMarkers(markers); } catch {}
}

function renderMetrics(state) {
  const account = state.account;
  const activeTrades = getActiveTrades();
  const exposure = activeTrades.reduce((sum, item) => sum + num(item.cost_idr), 0);
  let unrealized = 0;
  let hasUnrealized = false;
  for (const active of activeTrades) {
    const price = chartStates.get(active.pair)?.lastPrice;
    const pnl = positionPnl(active, price, account);
    if (pnl !== null) {
      unrealized += pnl;
      hasUnrealized = true;
    }
  }
  $("startingCash").textContent = IDR.format(account.starting_cash_idr);
  $("availableCash").textContent = IDR.format(account.cash_balance_idr);
  $("openExposure").textContent = IDR.format(exposure);
  const realized = num(state.metrics?.realized_pnl_idr);
  $("realizedPnl").textContent = formatSignedIdr(realized);
  $("realizedPnl").className = realized >= 0 ? "positive" : "negative";
  $("realizedReturn").textContent = PERCENT(state.metrics?.return_on_starting_cash_pct) +
    (hasUnrealized ? " · Open P&L " + formatSignedIdr(unrealized) : "");
  $("paperWinRate").textContent = state.metrics?.win_rate === null ? "—" : PERCENT(state.metrics?.win_rate);
  $("paperTradeCount").textContent = num(state.metrics?.closed_trades) + " closed · " +
    num(state.metrics?.wins) + " win / " + num(state.metrics?.losses) + " loss";
}

function renderEngine(state) {
  const account = state.account;
  const enabled = Boolean(account.enabled);
  $("engineStatus").innerHTML = '<span class="live-dot"></span> ' + (enabled ? "Paper engine running" : "Paper engine paused");
  $("engineIndicator").classList.toggle("running", enabled);
  $("engineIndicator").querySelector("strong").textContent = enabled ? "Running · 4 markets monitored" : "Paused";
  const pairs = Array.isArray(account.selected_pairs) ? account.selected_pairs : [account.pair];
  $("selectedMarkets").textContent = pairs.map((pair) => pairLabel(pair)).join(" · ");
  $("selectedStrategy").textContent = STRATEGIES[account.strategy] || account.strategy;
  $("activePosition").textContent = getActiveTrades().length + " / 4";
  $("lastScan").textContent = account.last_scan_at ? timestamp(account.last_scan_at) : "Belum berjalan";
  const states = account.pair_states || {};
  const latest = pairs.map((pair) => num(states[pair]?.last_processed_candle)).filter(Boolean);
  $("lastCandle").textContent = latest.length ? timestamp(Math.max(...latest)) : "Belum ada";
  $("startPaper").disabled = enabled;
  $("pausePaper").disabled = !enabled;
  $("scanNow").disabled = !enabled || scanInFlight;
  setFormDisabled(enabled);
}

function renderActivePositions() {
  const container = $("activePositions");
  container.replaceChildren();
  const active = getActiveTrades();
  if (!active.length) {
    const empty = document.createElement("div");
    empty.className = "active-empty";
    empty.textContent = "Belum ada pending order atau posisi terbuka. Setiap pair menunggu sinyalnya masing-masing.";
    container.appendChild(empty);
    return;
  }
  for (const trade of active) {
    const card = document.createElement("article");
    card.className = "active-position-card";
    const head = document.createElement("div");
    head.className = "active-position-head";
    const title = document.createElement("strong");
    title.textContent = pairLabel(trade.pair);
    const pill = document.createElement("span");
    pill.className = "trade-state-pill " + (trade.status === "open" ? "open" : "");
    pill.textContent = trade.status === "open" ? (trade.strategy === "ema200_macd_structured" ? "OPEN · " + (trade.legs?.length || 0) + "/3 TRANCHES" : trade.tp1_hit ? "TP1 HIT · RUNNER" : "OPEN") : "PENDING";
    head.append(title, pill);
    const grid = document.createElement("div");
    grid.className = "position-levels";
    const structured = trade.strategy === "ema200_macd_structured";
    const values = [
      ["ENTRY", trade.entry_price || trade.entry_limit],
      ["STOP", trade.stop_loss],
      [structured ? "TARGET" : "TP1", trade.tp1],
      ...(structured ? [["TRANCHES", (trade.legs?.length || 0) + " / 3"]] : [["TP2", trade.tp2]]),
      ["ORDER VALUE", trade.cost_idr || currentState.account.trade_size_idr / (structured ? 3 : 1)],
      ["OPEN P&L", positionPnl(trade, chartStates.get(trade.pair)?.lastPrice, currentState.account)],
    ];
    for (const [label, value] of values) {
      const item = document.createElement("div");
      item.className = "position-level";
      const small = document.createElement("span");
      small.textContent = label;
      const strong = document.createElement("strong");
      if (label === "ORDER VALUE") strong.textContent = IDR.format(num(value));
      else if (label === "OPEN P&L") strong.textContent = value === null ? "—" : formatSignedIdr(value);
      else strong.textContent = value ? NUMBER.format(Number(value)) : "—";
      item.append(small, strong);
      grid.appendChild(item);
    }
    card.append(head, grid);
    container.appendChild(card);
  }
}

function renderTrades(trades) {
  const body = $("paperTradeRows");
  body.replaceChildren();
  if (!trades.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 8;
    cell.className = "empty-cell";
    cell.textContent = "Belum ada closed trade.";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  for (const trade of trades) {
    const row = document.createElement("tr");
    const cells = [
      timestamp(trade.entry_time),
      pairLabel(trade.pair),
      STRATEGIES[trade.strategy] || trade.strategy || "—",
      NUMBER.format(trade.entry_price),
      NUMBER.format(trade.exit_price_avg),
      String(trade.exit_reason || "—").replaceAll("TIME_STOP_5M", "TIME STOP 5M").replaceAll("BE_STOP", "BE STOP"),
      IDR.format(trade.total_fees_idr),
      IDR.format(trade.pnl_idr) + " (" + PERCENT(trade.pnl_pct) + ")",
    ];
    cells.forEach((value, index) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (index === 6) cell.className = trade.pnl_idr > 0 ? "positive" : trade.pnl_idr < 0 ? "negative" : "";
      row.appendChild(cell);
    });
    body.appendChild(row);
  }
}

function renderState(state) {
  currentState = state;
  if (!formDirty) fillConfig(state.account);
  const pairs = Array.isArray(state.account.selected_pairs) ? state.account.selected_pairs : [state.account.pair];
  ensureCharts(pairs);
  const intervalLabel = INTERVALS[state.account.interval] || state.account.interval;
  const strategyLabel = STRATEGIES[state.account.strategy] || state.account.strategy;
  $("paperChartSubtitle").textContent = "Empat chart 2 × 2 · Candle " + intervalLabel +
    " · Tick stream live · " + strategyLabel;
  $("paperHistoryMeta").textContent = "Histori seluruh strategi · label strategi ditampilkan per transaksi · maksimal 100 transaksi terbaru.";
  renderMetrics(state);
  renderEngine(state);
  renderActivePositions();
  renderTrades(state.trades || []);
  for (const pair of pairs) {
    renderPositionOnChart(pair);
    buildMarkersForPair(pair);
    updateMarketCardPnl(pair);
  }
}

async function loadState(quiet = false) {
  try {
    const state = await requestJson("/api/paper/state");
    renderState(state);
    if (!quiet && !state.account.last_error) {
      setStatus(state.account.enabled ? "Paper engine multi-market aktif." : "Paper engine dijeda.", "success");
    }
    if (state.account.enabled) startPolling();
    else stopPolling();
    syncTickFeeds();
    return state;
  } catch (error) {
    stopPolling();
    stopTickFeeds();
    setStatus(error.message + " Pastikan halaman dibuka dari sesi pemilik project Hatchable.", "error");
    $("engineStatus").textContent = "Account access required";
    return null;
  }
}

function stopPolling() {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = null;
}

function scheduleScan() {
  const account = currentState?.account;
  if (!account?.enabled) return;
  const seconds = ({ "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 })[account.interval] || 300;
  const nextClose = (Math.floor(Date.now() / 1000 / seconds) + 1) * seconds;
  const delay = Math.max(750, nextClose * 1000 + 1200 - Date.now());
  scanTimer = setTimeout(async () => {
    scanTimer = null;
    await scanNow(true);
    if (!scanTimer && currentState?.account?.enabled) scheduleScan();
  }, delay);
}

function startPolling() {
  if (!currentState?.account?.enabled) return;
  if (!scanTimer) scheduleScan();
}

async function scanNow(silent = false) {
  if (scanInFlight || !currentState?.account?.enabled || document.hidden) return;
  scanInFlight = true;
  $("scanNow").disabled = true;
  try {
    const result = await requestJson("/api/paper/scan", { method: "POST", body: JSON.stringify({}) });
    if (result.processed_candles > 0) {
      setStatus(result.message + " " + result.processed_candles + " candle · " +
        result.entry_fills + " entry fill · " + result.closed_trades + " closed trade baru.", "success");
    } else if (!silent) {
      const initialized = (result.initialized_pairs || []).join(", ");
      setStatus(initialized ? "Market initialized: " + initialized : result.message, "success");
    }
    await loadState(true);
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    scanInFlight = false;
    if (currentState) renderEngine(currentState);
  }
}

function shouldTickTrigger(tick, active, account) {
  if (!active) return false;
  if (active.status === "pending") return tick.price <= Number(active.entry_limit);
  if (active.status !== "open") return false;
  const entryTime = Number(active.entry_time || active.entry_candle || 0);
  const timeStopDue = active.strategy === "scalping" && entryTime > 0 &&
    tick.timestamp - entryTime >= 5 * 60;
  let stopPrice = num(active.stop_loss);
  if (active.tp1_hit) {
    const stored = Number(active.break_even_stop_loss);
    const fee = num(account?.fee_sell_pct ?? active.fee_sell_pct);
    const slippage = num(account?.slippage_pct);
    const quantity = num(active.remaining_quantity);
    const totalQuantity = num(active.quantity);
    const cost = num(active.cost_idr);
    const factor = (1 - slippage / 100) * (1 - fee / 100);
    const calculated = quantity > 0 && totalQuantity > 0 && cost > 0 && factor > 0
      ? (cost * quantity / totalQuantity) / (quantity * factor) : NaN;
    const breakEven = Number.isFinite(stored) && stored > 0 ? stored : calculated;
    if (Number.isFinite(breakEven) && breakEven > 0) stopPrice = Math.max(stopPrice, breakEven);
  }
  return tick.price <= stopPrice ||
    (!active.tp1_hit && tick.price >= Number(active.tp1)) ||
    tick.price >= Number(active.tp2) || timeStopDue;
}

function updateFeedCard(pair, status) {
  const state = chartStates.get(pair);
  if (!state) return;
  state.feedStatus.textContent = status;
  state.feedStatus.className = "market-feed-state " +
    (status === "Connected" ? "feed-connected" : status === "Reconnecting" ? "feed-reconnecting" : "");
}

function onMarketTick(feed, tick) {
  feed.recentTicks.push(tick);
  feed.recentTicks = feed.recentTicks.filter((item) =>
    tick.timestamp - item.timestamp <= 15 && tick.timestamp >= item.timestamp
  ).slice(-24);
  const chart = chartStates.get(tick.pair);
  if (chart) {
    chart.recentTicks = feed.recentTicks;
    updateChartFromTick(feed, tick);
  }
  updateMarketCardPnl(tick.pair);

  const account = currentState?.account;
  if (!account?.enabled || account.strategy !== "scalping") return;
  const active = getActiveTrades().find((item) => item.pair === tick.pair) || null;
  if (active) {
    if (!shouldTickTrigger(tick, active, account)) return;
    tick.entry_signal = false;
  } else {
    const signal = signalFromRecentTicks(feed, tick);
    if (!signal) return;
    tick.entry_signal = true;
    tick.signal_context = signal;
  }
  if (tickQueue.length >= 500) {
    setFeedStatus("Tick backlog · trigger skipped", "reconnecting");
    return;
  }
  tickQueue.push(tick);
  processTickQueue();
}

function consumeTradePublication(feed, publication) {
  if (!publication) return;
  if (Number.isFinite(Number(publication.offset))) feed.offset = Number(publication.offset);
  const rows = Array.isArray(publication.data)
    ? publication.data
    : Array.isArray(publication.data?.data) ? publication.data.data : [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const pairId = String(row[0] || "").toLowerCase();
    const pair = marketById.get(pairId)?.pair;
    const timestampValue = Number(row[1]);
    const sequence = Number(row[2]);
    const side = String(row[3] || "").toLowerCase();
    const price = Number(row[4]);
    const quoteVolume = Number(row[5] || 0);
    const baseVolume = Number(row[6] || 0);
    if (pair !== feed.pair || pairId !== feed.pairId ||
        !Number.isSafeInteger(timestampValue) ||
        !Number.isSafeInteger(sequence) || sequence <= feed.lastSequence ||
        !Number.isFinite(price) || price <= 0) continue;
    feed.lastSequence = sequence;
    onMarketTick(feed, { pair, timestamp: timestampValue, sequence, side, price, quoteVolume, baseVolume });
  }
}

function stopTickFeeds() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (pingTimer) clearInterval(pingTimer);
  reconnectTimer = null;
  pingTimer = null;
  const socket = tickSocket;
  tickSocket = null;
  tickFeeds.clear();
  if (socket && socket.readyState < WebSocket.CLOSING) {
    try { socket.close(1000, "Paper feeds stopped"); } catch {}
  }
  setFeedStatus("Not connected", "off");
}

function scheduleFeedReconnect() {
  if (reconnectTimer || !tickFeeds.size) return;
  const delay = Math.min(30000, 1000 * (2 ** Math.min(reconnectAttempt, 5)));
  reconnectAttempt += 1;
  setFeedStatus("Reconnecting", "reconnecting");
  for (const feed of tickFeeds.values()) updateFeedCard(feed.pair, "Reconnecting");
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (tickFeeds.size) connectTickSocket();
  }, delay);
}

function connectTickSocket() {
  if (!tickFeeds.size) return;
  if (tickSocket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(tickSocket.readyState)) return;
  setFeedStatus("Connecting", "reconnecting");
  let socket;
  try {
    socket = new WebSocket("wss://ws3.indodax.com/ws/");
  } catch {
    setFeedStatus("Connection unavailable", "reconnecting");
    scheduleFeedReconnect();
    return;
  }
  tickSocket = socket;
  const subscriptions = new Map();

  socket.onopen = () => {
    if (tickSocket !== socket) return;
    socket.send(JSON.stringify({ params: { token: INDODAX_WS_TOKEN }, id: 1 }));
    setFeedStatus("Authenticating", "reconnecting");
  };

  socket.onmessage = (event) => {
    if (tickSocket !== socket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }

    if (message.id === 1) {
      if (message.error) {
        setFeedStatus("Authentication failed", "reconnecting");
        socket.close();
        return;
      }
      let subId = 20;
      for (const feed of tickFeeds.values()) {
        const id = subId++;
        feed.subscriptionId = id;
        subscriptions.set(id, feed);
        const params = { channel: feed.channel };
        if (feed.offset !== null) {
          params.recover = true;
          params.offset = feed.offset;
        }
        socket.send(JSON.stringify({ method: 1, params, id }));
      }
      return;
    }

    const feed = subscriptions.get(message.id);
    if (feed && message.result) {
      const result = message.result;
      if (Array.isArray(result.publications)) {
        result.publications.forEach((publication) => consumeTradePublication(feed, publication));
      }
      if (Number.isFinite(Number(result.offset))) feed.offset = Number(result.offset);
      feed.status = "Connected";
      updateFeedCard(feed.pair, "Connected");
      const connected = [...tickFeeds.values()].filter((item) => item.status === "Connected").length;
      setFeedStatus(connected + " / " + tickFeeds.size + " feeds connected", connected === tickFeeds.size ? "connected" : "reconnecting");
      reconnectAttempt = 0;
      if (!pingTimer) pingTimer = setInterval(() => {
        if (tickSocket === socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ method: 7, id: 90 }));
        }
      }, 25000);
      return;
    }

    if (message.result?.channel) {
      const stream = [...tickFeeds.values()].find((item) => item.channel === message.result.channel);
      if (stream) consumeTradePublication(stream, message.result.data);
    }
  };

  socket.onerror = () => {
    if (tickSocket === socket) setFeedStatus("Connection interrupted", "reconnecting");
    try { socket.close(); } catch {}
  };

  socket.onclose = () => {
    if (tickSocket !== socket) return;
    tickSocket = null;
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    if (tickFeeds.size) scheduleFeedReconnect();
    else setFeedStatus("Not connected", "off");
  };
}

function syncTickFeeds() {
  const pairs = Array.isArray(currentState?.account?.selected_pairs)
    ? currentState.account.selected_pairs
    : [currentState?.account?.pair].filter(Boolean);
  const normalized = pairs.map((pair) => String(pair).toUpperCase());
  const same = normalized.length === tickFeeds.size && normalized.every((pair) => tickFeeds.has(pair));
  if (same) {
    if (!tickSocket && !reconnectTimer) connectTickSocket();
    return;
  }
  stopTickFeeds();
  const pairStates = currentState?.account?.pair_states || {};
  for (const pair of normalized) {
    const market = marketBySymbol.get(pair);
    if (!market) continue;
    tickFeeds.set(pair, {
      pair,
      pairId: market.id,
      channel: "market:trade-activity-" + market.id,
      offset: null,
      lastSequence: num(pairStates[pair]?.last_tick_sequence),
      recentTicks: [],
      status: "Connecting",
    });
    updateFeedCard(pair, "Connecting");
  }
  reconnectAttempt = 0;
  connectTickSocket();
}

async function processTickQueue() {
  if (tickQueueBusy) return;
  tickQueueBusy = true;
  try {
    while (tickQueue.length) {
      const tick = tickQueue.shift();
      const account = currentState?.account;
      if (!account?.enabled || account.strategy !== "scalping" ||
          !(account.selected_pairs || [account.pair]).includes(tick.pair)) continue;
      const active = getActiveTrades().find((item) => item.pair === tick.pair) || null;
      const entrySignal = !active && tick.entry_signal === true;
      const exitSignal = Boolean(active && shouldTickTrigger(tick, active, account));
      if (!entrySignal && !exitSignal) continue;
      const age = Math.floor(Date.now() / 1000) - tick.timestamp;
      if (age > 15 || age < -15) continue;

      let finished = false;
      for (let attempt = 0; attempt < 8 && !finished; attempt += 1) {
        try {
          const result = await requestJson("/api/paper/tick", {
            method: "POST",
            body: JSON.stringify({
              pair: tick.pair,
              price: tick.price,
              timestamp: tick.timestamp,
              sequence: tick.sequence,
              side: tick.side,
              entry_signal: entrySignal,
              signal_context: entrySignal ? tick.signal_context : null,
            }),
          });
          finished = true;
          if (!["none", "duplicate", "signal_rejected", "cooldown"].includes(result.action)) {
            setStatus(result.message, "success");
            await loadState(true);
          }
        } catch (error) {
          if (error.code === "PAPER_LOCKED" && attempt < 7) {
            await new Promise((resolve) => setTimeout(resolve, Math.min(1200, 150 * (2 ** attempt))));
          } else {
            finished = true;
            if (error.code !== "STALE_TICK") setStatus(error.message, "error");
          }
        }
      }
    }
  } finally {
    tickQueueBusy = false;
    if (tickQueue.length) processTickQueue();
  }
}

async function configurePaper() {
  const payload = configPayload();
  const pairError = validateSelectedPairs(payload.selected_pairs);
  if (pairError) throw new Error(pairError);
  if (!Number.isFinite(payload.starting_cash_idr) || payload.starting_cash_idr < 100000 ||
      payload.starting_cash_idr > 1000000000000) throw new Error("Modal simulasi harus Rp100.000 sampai Rp1 triliun.");
  if (!Number.isFinite(payload.trade_size_idr) || payload.trade_size_idr < 10000 ||
      payload.trade_size_idr > payload.starting_cash_idr) throw new Error("Ukuran order minimal Rp10.000 dan tidak boleh melebihi modal.");
  if ([payload.fee_buy_pct, payload.fee_sell_pct].some((v) => !Number.isFinite(v) || v < 0 || v > 5) ||
      !Number.isFinite(payload.slippage_pct) || payload.slippage_pct < 0 || payload.slippage_pct > 5) {
    throw new Error("Fee dan slippage harus berada di antara 0% sampai 5%.");
  }

  const result = await requestJson("/api/paper/control", {
    method: "POST",
    body: JSON.stringify({ action: "configure", ...payload }),
  });
  formDirty = false;
  await loadState(true);
  setStatus(result.message, "success");
}

async function startPaper() {
  try {
    if (!currentState) await loadState(true);
    if (!currentState) return;
    if (configDiffers(currentState.account)) await configurePaper();
    const result = await requestJson("/api/paper/control", {
      method: "POST",
      body: JSON.stringify({ action: "start" }),
    });
    await loadState(true);
    setStatus(result.message + " Scan awal menginisialisasi setiap market secara independen.", "success");
    await scanNow(true);
    startPolling();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function pausePaper() {
  try {
    const result = await requestJson("/api/paper/control", {
      method: "POST",
      body: JSON.stringify({ action: "pause" }),
    });
    stopPolling();
    await loadState(true);
    setStatus(result.message, "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function resetPaper() {
  if (!confirm("Reset simulasi? Semua closed trade, semua posisi aktif, dan hasil seluruh market akan dihapus. Modal virtual kembali ke awal.")) return;
  try {
    if (currentState?.account?.enabled) {
      await requestJson("/api/paper/control", { method: "POST", body: JSON.stringify({ action: "pause" }) });
    }
    stopPolling();
    const result = await requestJson("/api/paper/control", {
      method: "POST",
      body: JSON.stringify({ action: "reset", ...configPayload() }),
    });
    formDirty = false;
    tickQueue = [];
    await loadState(true);
    setStatus(result.message, "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function bindEvents() {
  $("paperConfigForm").addEventListener("input", () => { formDirty = true; });
  $("paperConfigForm").addEventListener("change", () => { formDirty = true; });
  $("paperStrategy").addEventListener("change", updateStrategyControls);
  $("savePaperConfig").addEventListener("click", async () => {
    try { await configurePaper(); } catch (error) { setStatus(error.message, "error"); }
  });
  $("startPaper").addEventListener("click", startPaper);
  $("pausePaper").addEventListener("click", pausePaper);
  $("scanNow").addEventListener("click", () => scanNow());
  $("refreshPaper").addEventListener("click", () => loadState());
  $("resetPaper").addEventListener("click", resetPaper);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && currentState?.account?.enabled) {
      loadState(true);
      scanNow(true);
    }
  });
  window.addEventListener("beforeunload", () => {
    stopTickFeeds();
    stopPolling();
  });
}

async function boot() {
  bindEvents();
  try {
    await loadMarketPairs();
    populatePairSelects(DEFAULT_PAIRS);
    await loadState();
  } catch (error) {
    setStatus("Gagal memuat market Indodax: " + error.message, "error");
  }
}

boot();