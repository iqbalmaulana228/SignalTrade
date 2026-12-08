const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "signaltrade.live.setup.v1";
const IDR = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});
const PRICE = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 });
const QTY = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 });
const FALLBACK_PAIRS = [
  { pair: "BTCIDR", id: "btcidr", coin: "BTC", name: "Bitcoin", volume_idr: 0, min_order_idr: 10000 },
  { pair: "ETHIDR", id: "ethidr", coin: "ETH", name: "Ethereum", volume_idr: 0, min_order_idr: 10000 },
  { pair: "SOLIDR", id: "solidr", coin: "SOL", name: "Solana", volume_idr: 0, min_order_idr: 10000 },
];
const STRATEGIES = {
  scalping: "Scalping · Tick momentum",
  baseline: "Baseline · EMA 9/21",
  ema200: "EMA 200 · Trend filter",
  ema200_adx: "EMA 200 + ADX 14",
  ema200_macd_structured: "Structured · EMA 200 4H + MACD",
};
const INTERVAL_SECONDS = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
};
const DEFAULTS = {
  pair: "BTCIDR",
  strategy: "scalping",
  interval: "1m",
  orderSize: 100000,
  riskModel: "adaptive",
  stopPct: 0.75,
  tp1R: 1.25,
  tp2R: 2,
  riskPerTrade: 1,
  dailyLoss: 3,
  maxPositions: "1",
  entryMode: "manual",
  feeBuy: 0.1,
  feeSell: 0.1,
  slippage: 0.05,
};
const INDODAX_WS_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE5NDY2MTg0MTV9.UR1lBM6Eqh0yWz-PVirw1uPCxe60FdchR8eNVdsskeo";

let chart = null;
let candlesSeries = null;
let emaFastSeries = null;
let emaSlowSeries = null;
let chartLines = {};
let chartBars = [];
let currentBar = null;
let emaFastBase = null;
let emaSlowBase = null;
let emaFastLive = null;
let emaSlowLive = null;
let chartPair = "";
let chartInterval = "1m";
let chartLoading = false;
let chartLoadSequence = 0;
let resizeObserver = null;
let lastPrice = 0;
let lastSequence = 0;
let tickOffset = null;
let tickPair = "";
let tickChannel = "";
let tickSocket = null;
let reconnectTimer = null;
let pingTimer = null;
let reconnectAttempt = 0;
let ticksSeen = 0;
let recentTrades = [];
let savedSettings = false;
let marketPairs = [...FALLBACK_PAIRS];
let marketPairBySymbol = new Map(marketPairs.map((item) => [item.pair, item]));
let marketPairById = new Map(marketPairs.map((item) => [item.id, item]));

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function percent(value) {
  const n = number(value, NaN);
  return Number.isFinite(n) ? (n > 0 ? "+" : "") + n.toFixed(2) + "%" : "—";
}

function localTime(epochSeconds) {
  if (!epochSeconds) return "—";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(Number(epochSeconds) * 1000)) + " WIB";
}

async function requestJson(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Request gagal (" + response.status + ").");
  return body;
}

function pairLabel(pair) {
  const meta = marketPairBySymbol.get(String(pair || "").toUpperCase());
  return meta ? meta.coin + " / IDR" : String(pair || "—");
}

function formatCompactIdr(value) {
  const amount = number(value);
  if (amount >= 1e12) return "Rp" + (amount / 1e12).toFixed(1) + "T";
  if (amount >= 1e9) return "Rp" + (amount / 1e9).toFixed(1) + "B";
  if (amount >= 1e6) return "Rp" + (amount / 1e6).toFixed(1) + "M";
  if (amount > 0) return IDR.format(amount);
  return "Belum ada data";
}

function updateMarketPairOptions() {
  const search = String($("marketSearch").value || "").trim().toLowerCase();
  const matches = marketPairs.filter((item) =>
    !search ||
    item.pair.toLowerCase().includes(search) ||
    item.coin.toLowerCase().includes(search) ||
    String(item.name || "").toLowerCase().includes(search)
  );
  const count = matches.length;
  $("marketAvailability").textContent = count + " dari " + marketPairs.length + " market aktif";

  for (const selectId of ["chartPairSelect", "setupPair"]) {
    const select = $(selectId);
    const previous = select.value || DEFAULTS.pair;
    const list = [...matches];
    if (previous && !list.some((item) => item.pair === previous)) {
      const selected = marketPairBySymbol.get(previous);
      if (selected) list.unshift(selected);
    }
    select.replaceChildren();
    for (const item of list) {
      const option = document.createElement("option");
      option.value = item.pair;
      option.textContent = item.coin + " / IDR · " + (item.name || item.coin);
      select.appendChild(option);
    }
    if (list.some((item) => item.pair === previous)) {
      select.value = previous;
    } else if (list.length) {
      select.value = list[0].pair;
    }
  }

  updateSelectedMarketMeta();
}

function updateSelectedMarketMeta() {
  const pair = $("setupPair").value;
  const item = marketPairBySymbol.get(pair);
  if (!item) {
    $("selectedMarketMeta").textContent = "Informasi market belum tersedia.";
    return;
  }
  const volume = formatCompactIdr(item.volume_idr);
  const minimum = item.min_order_idr > 0 ? IDR.format(item.min_order_idr) : "Tidak diketahui";
  $("selectedMarketMeta").textContent =
    (item.name || item.coin) + " · Turnover 24 jam " + volume + " · Minimum order " + minimum +
    (item.volume_idr > 0 ? "" : " · Belum ada turnover tercatat; periksa likuiditas sebelum memilih market.");
}

async function loadMarketPairs() {
  try {
    const data = await requestJson("/api/market/pairs");
    if (!Array.isArray(data.pairs) || !data.pairs.length) throw new Error("Daftar market kosong.");
    marketPairs = data.pairs
      .filter((item) => /^[A-Z0-9]+IDR$/.test(String(item.pair || "")) && item.id)
      .map((item) => ({
        pair: String(item.pair).toUpperCase(),
        id: String(item.id).toLowerCase(),
        coin: String(item.coin || item.pair.replace(/IDR$/, "")).toUpperCase(),
        name: String(item.name || item.coin || item.pair.replace(/IDR$/, "")),
        volume_idr: number(item.volume_idr),
        last: number(item.last),
        min_order_idr: number(item.min_order_idr),
        min_quantity: number(item.min_quantity),
        logo: String(item.logo || ""),
      }));
    if (!marketPairs.length) throw new Error("Tidak ada market IDR aktif.");
    marketPairBySymbol = new Map(marketPairs.map((item) => [item.pair, item]));
    marketPairById = new Map(marketPairs.map((item) => [item.id, item]));
    updateMarketPairOptions();
    $("marketAvailability").textContent = marketPairs.length + " market IDR aktif · volume 24 jam";
  } catch (error) {
    console.warn("Live market list fallback", String(error?.message || error));
    marketPairs = [...FALLBACK_PAIRS];
    marketPairBySymbol = new Map(marketPairs.map((item) => [item.pair, item]));
    marketPairById = new Map(marketPairs.map((item) => [item.id, item]));
    updateMarketPairOptions();
    $("marketAvailability").textContent = "Market list terbatas · " + marketPairs.length + " pair";
  }
}

function getSettings() {
  return {
    pair: $("setupPair").value,
    strategy: $("setupStrategy").value,
    interval: $("setupInterval").value,
    orderSize: number($("setupOrderSize").value),
    riskModel: $("setupRiskModel").value,
    stopPct: number($("setupStopPct").value),
    tp1R: number($("setupTp1R").value),
    tp2R: number($("setupTp2R").value),
    riskPerTrade: number($("setupRiskPerTrade").value),
    dailyLoss: number($("setupDailyLoss").value),
    maxPositions: $("setupMaxPositions").value,
    entryMode: $("setupEntryMode").value,
    feeBuy: number($("setupFeeBuy").value),
    feeSell: number($("setupFeeSell").value),
    slippage: number($("setupSlippage").value),
  };
}

function applySettings(settings) {
  const selectedPair = marketPairBySymbol.has(settings.pair) ? settings.pair : DEFAULTS.pair;
  $("setupPair").value = selectedPair;
  $("setupStrategy").value = settings.strategy;
  $("setupInterval").value = settings.interval;
  $("setupOrderSize").value = settings.orderSize;
  $("setupRiskModel").value = settings.riskModel;
  $("setupStopPct").value = settings.stopPct;
  $("setupTp1R").value = settings.tp1R;
  $("setupTp2R").value = settings.tp2R;
  $("setupRiskPerTrade").value = settings.riskPerTrade;
  $("setupDailyLoss").value = settings.dailyLoss;
  $("setupMaxPositions").value = settings.maxPositions;
  $("setupEntryMode").value = settings.entryMode;
  $("setupFeeBuy").value = settings.feeBuy;
  $("setupFeeSell").value = settings.feeSell;
  $("setupSlippage").value = settings.slippage;
  $("chartPairSelect").value = selectedPair;
  updateMarketPairOptions();
  updateTimeframeButtons(settings.interval);
  updateStrategyHelp();
  updateRiskModelFields();
  updateReferencePreview();
}

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    applySettings({ ...DEFAULTS, ...saved });
    savedSettings = true;
    $("setupSaveState").textContent = "Saved locally";
  } catch (error) {
    console.warn("Could not read saved live setup", String(error?.message || error));
  }
}

function markSettingsDirty() {
  savedSettings = false;
  $("setupSaveState").textContent = "Unsaved";
  updateReferencePreview();
}

function validateSettings(settings) {
  if (!Number.isFinite(settings.orderSize) || settings.orderSize < 10000) return "Order value minimum Rp10.000.";
  if (settings.orderSize > 1000000000) return "Order value terlalu besar untuk setup ini.";
  if (settings.riskPerTrade <= 0 || settings.riskPerTrade > 10) return "Risk per trade harus di atas 0 dan maksimal 10%.";
  if (settings.dailyLoss <= 0 || settings.dailyLoss > 100) return "Daily loss limit harus di atas 0 dan maksimal 100%.";
  if (settings.tp1R <= 0 || settings.tp2R <= settings.tp1R) return "TP2 harus lebih besar dari TP1.";
  if (settings.riskModel === "fixed" && (settings.stopPct < 0.05 || settings.stopPct > 10)) return "Stop distance fixed harus di antara 0,05% dan 10%.";
  if ([settings.feeBuy, settings.feeSell, settings.slippage].some((v) => v < 0 || v > 5)) return "Fee dan slippage harus di antara 0% dan 5%.";
  return "";
}

function saveSettings(event) {
  if (event) event.preventDefault();
  const settings = getSettings();
  const error = validateSettings(settings);
  if (error) {
    $("setupSaveState").textContent = error;
    $("setupSaveState").classList.add("save-error");
    return;
  }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    savedSettings = true;
    $("setupSaveState").textContent = "Saved locally";
    $("setupSaveState").classList.remove("save-error");
    $("setupReviewMessage").textContent = "Setup tersimpan di browser ini. Belum ada konfigurasi yang dikirim ke akun exchange.";
    $("setupReviewMessage").hidden = false;
  } catch (storageError) {
    $("setupSaveState").textContent = "Save unavailable";
    $("setupReviewMessage").textContent = "Browser tidak mengizinkan penyimpanan lokal. Pengaturan masih aktif sampai halaman ditutup.";
    $("setupReviewMessage").hidden = false;
  }
}

function resetSettings() {
  try { localStorage.removeItem(SETTINGS_KEY); } catch {}
  savedSettings = false;
  applySettings({ ...DEFAULTS });
  setMarketPair(DEFAULTS.pair);
  $("setupSaveState").textContent = "Default draft";
  $("setupSaveState").classList.remove("save-error");
  $("setupReviewMessage").hidden = true;
  updateReferencePreview();
}

function updateStrategyHelp() {
  const strategy = $("setupStrategy").value;
  const scalping = strategy === "scalping";
  const structured = strategy === "ema200_macd_structured";
  const intervalSelect = $("setupInterval");
  const allowed = scalping ? ["1m", "5m"]
    : structured ? ["5m", "15m", "30m"] : null;
  intervalSelect.querySelectorAll("option").forEach((option) => {
    option.disabled = Boolean(allowed && !allowed.includes(option.value));
  });
  if (allowed && !allowed.includes(intervalSelect.value)) intervalSelect.value = structured ? "5m" : "1m";
  document.querySelectorAll("[data-interval]").forEach((button) => {
    button.disabled = Boolean(allowed && !allowed.includes(button.dataset.interval));
  });
  updateTimeframeButtons(intervalSelect.value);
  const explanations = {
    scalping: "Entry dievaluasi pada setiap tick pasar. Filter: EMA 5/13, RSI 48–72, momentum 15 detik, dan dominasi volume beli.",
    baseline: "Sinyal berbasis EMA 9/21, RSI, dan volume. Gunakan candle tertutup sebagai konteks utama.",
    ema200: "Mengikuti arah tren utama: harga berada di atas EMA 200 dan kemiringan EMA mendukung.",
    ema200_adx: "EMA 200 ditambah filter kekuatan tren ADX 14 minimal 20.",
    ema200_macd_structured: "Mode riset saja: bias EMA 200 dari candle 4H tertutup, MACD 12/26/9 bullish cross di bawah nol pada 5m/15m/30m, hingga tiga entry bertahap pada harga lebih rendah. Target 0,25R untuk rata-rata 1–2 entry, 0,5R setelah entry ketiga. Bukan bukti win rate 87%. Eksekusi live tetap terkunci.",
  };
  $("strategyExplainer").textContent = explanations[strategy] || "Pilih strategi untuk melihat ringkasannya.";
}

function updateRiskModelFields() {
  $("fixedStopField").hidden = $("setupRiskModel").value !== "fixed";
  updateReferencePreview();
}

function updateTimeframeButtons(interval) {
  document.querySelectorAll("[data-interval]").forEach((button) => {
    const active = button.dataset.interval === interval;
    button.classList.toggle("selected", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function calculateAtr(bars, period = 14) {
  if (!bars || bars.length < period + 1) return null;
  const values = [];
  for (let i = bars.length - period; i < bars.length; i += 1) {
    const current = bars[i];
    const previous = bars[i - 1];
    values.push(Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close)
    ));
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function currentStopPercent(price, settings) {
  if (settings.riskModel === "fixed") return settings.stopPct;
  const atr = calculateAtr(chartBars);
  const volatilityDistance = atr && price > 0 ? (atr * 0.8 / price) * 100 : 0.75;
  const costFloor = settings.feeBuy + settings.feeSell + (2 * settings.slippage) + 0.15;
  return Math.max(volatilityDistance, costFloor);
}

function referenceLevels(price, settings = getSettings()) {
  if (!(price > 0)) return null;
  const stopPct = currentStopPercent(price, settings);
  const riskDistance = price * stopPct / 100;
  return {
    entry: price,
    stop: price - riskDistance,
    tp1: price + riskDistance * settings.tp1R,
    tp2: price + riskDistance * settings.tp2R,
    stopPct,
  };
}

function upsertChartLine(key, price, title, color, lineStyle) {
  if (!candlesSeries || !(price > 0)) return;
  if (!chartLines[key]) {
    chartLines[key] = candlesSeries.createPriceLine({
      price,
      color,
      lineWidth: 1,
      lineStyle,
      axisLabelVisible: true,
      title,
    });
  } else {
    chartLines[key].applyOptions({ price, title, color, lineStyle });
  }
}

function updateReferenceLines() {
  if (!candlesSeries || !(lastPrice > 0)) return;
  const levels = referenceLevels(lastPrice);
  if (!levels) return;
  const styles = window.LightweightCharts?.LineStyle || {};
  upsertChartLine("entry", levels.entry, "REFERENCE", "#667085", styles.Dotted ?? 1);
  upsertChartLine("stop", levels.stop, "STOP", "#d9485f", styles.Dashed ?? 2);
  upsertChartLine("tp1", levels.tp1, "TP1", "#16865d", styles.Dotted ?? 1);
  upsertChartLine("tp2", levels.tp2, "TP2", "#16865d", styles.Dashed ?? 2);
}

function updateReferencePreview() {
  const settings = getSettings();
  const price = lastPrice;
  const quantity = price > 0 ? settings.orderSize / price : 0;
  $("estimatedQuantity").textContent = quantity > 0 ? QTY.format(quantity) : "Menunggu harga";
  $("estimatedOrderValue").textContent = IDR.format(settings.orderSize || 0);
  $("chartEstimatedQty").textContent = quantity > 0 ? QTY.format(quantity) : "—";
  const levels = referenceLevels(price, settings);
  if (!levels) {
    $("referenceStop").textContent = "—";
    $("referenceTp1").textContent = "—";
    $("referenceTp2").textContent = "—";
    $("estimatedLoss").textContent = "—";
    $("riskBudget").textContent = "Menunggu saldo akun";
    return;
  }
  $("referenceStop").textContent = PRICE.format(levels.stop);
  $("referenceTp1").textContent = PRICE.format(levels.tp1);
  $("referenceTp2").textContent = PRICE.format(levels.tp2);
  const modeledLossPct = levels.stopPct + settings.feeBuy + settings.feeSell + (2 * settings.slippage);
  $("estimatedLoss").textContent = IDR.format(settings.orderSize * modeledLossPct / 100);
  $("riskBudget").textContent = " " + settings.riskPerTrade.toFixed(2) + "% equity";
  updateReferenceLines();
}

function emaSeries(bars, period) {
  if (!bars.length) return [];
  const alpha = 2 / (period + 1);
  let value = number(bars[0].close);
  const result = [{ time: bars[0].time, value }];
  for (let index = 1; index < bars.length; index += 1) {
    value = number(bars[index].close) * alpha + value * (1 - alpha);
    result.push({ time: bars[index].time, value });
  }
  return result;
}

function removeChartLines() {
  if (!candlesSeries) return;
  Object.values(chartLines).forEach((line) => {
    try { candlesSeries.removePriceLine(line); } catch {}
  });
  chartLines = {};
}

function ensureChart() {
  if (chart || !window.LightweightCharts) return;
  const container = $("liveChart");
  if (!container) return;
  chart = LightweightCharts.createChart(container, {
    width: Math.max(320, container.clientWidth || 760),
    height: container.clientHeight || 420,
    layout: {
      background: { type: "solid", color: "#ffffff" },
      textColor: "#64748b",
      fontFamily: "Arial, sans-serif",
    },
    grid: {
      vertLines: { color: "#f0f2f6" },
      horzLines: { color: "#f0f2f6" },
    },
    rightPriceScale: { borderColor: "#e5e9f0" },
    timeScale: {
      borderColor: "#e5e9f0",
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 5,
    },
    crosshair: { mode: LightweightCharts.CrosshairMode?.Normal ?? 0 },
    localization: { priceFormatter: (value) => PRICE.format(value) },
  });
  candlesSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
    upColor: "#16865d",
    downColor: "#d9485f",
    borderVisible: false,
    wickUpColor: "#16865d",
    wickDownColor: "#d9485f",
    priceLineVisible: false,
  });
  emaFastSeries = chart.addSeries(LightweightCharts.LineSeries, {
    color: "#174ea6",
    lineWidth: 2,
    title: "EMA 5",
    lastValueVisible: false,
    priceLineVisible: false,
  });
  emaSlowSeries = chart.addSeries(LightweightCharts.LineSeries, {
    color: "#d08a23",
    lineWidth: 2,
    title: "EMA 13",
    lastValueVisible: false,
    priceLineVisible: false,
  });
  if ("ResizeObserver" in window) {
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect?.width && rect?.height && chart) {
        chart.applyOptions({ width: rect.width, height: rect.height });
      }
    });
    resizeObserver.observe(container);
  } else {
    window.addEventListener("resize", () => {
      if (chart) chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
    });
  }
}

async function loadChartHistory() {
  const requestId = ++chartLoadSequence;
  const pair = $("chartPairSelect").value;
  const interval = $("setupInterval").value;
  const intervalSeconds = INTERVAL_SECONDS[interval] || 60;
  chartPair = pair;
  chartInterval = interval;
  $("marketPairTitle").textContent = pairLabel(pair);
  currentBar = null;
  chartBars = [];
  emaFastBase = null;
  emaSlowBase = null;
  emaFastLive = null;
  emaSlowLive = null;
  removeChartLines();
  if (candlesSeries) candlesSeries.setData([]);
  if (emaFastSeries) emaFastSeries.setData([]);
  if (emaSlowSeries) emaSlowSeries.setData([]);
  $("chartLoading").hidden = false;
  $("chartLoading").textContent = "Memuat candle " + pairLabel(pair) + "...";
  try {
    const history = await requestJson(
      "/api/market/candles?pair=" + encodeURIComponent(pair) +
      "&interval=" + encodeURIComponent(interval) + "&limit=180"
    );
    if (requestId !== chartLoadSequence || pair !== $("chartPairSelect").value || interval !== $("setupInterval").value) return;
    const now = Math.floor(Date.now() / 1000);
    chartBars = (history.candles || [])
      .filter((bar) => Number(bar.time) + intervalSeconds <= now)
      .sort((a, b) => a.time - b.time)
      .slice(-180);
    candlesSeries.setData(chartBars);
    const fast = emaSeries(chartBars, 5);
    const slow = emaSeries(chartBars, 13);
    emaFastSeries.setData(fast);
    emaSlowSeries.setData(slow);
    emaFastBase = fast.length ? fast[fast.length - 1].value : null;
    emaSlowBase = slow.length ? slow[slow.length - 1].value : null;
    if (currentBar && (!chartBars.length || currentBar.time > chartBars[chartBars.length - 1].time)) {
      candlesSeries.update({ ...currentBar });
      const fastAlpha = 2 / 6;
      const slowAlpha = 2 / 14;
      emaFastLive = emaFastBase === null ? currentBar.close : currentBar.close * fastAlpha + emaFastBase * (1 - fastAlpha);
      emaSlowLive = emaSlowBase === null ? currentBar.close : currentBar.close * slowAlpha + emaSlowBase * (1 - slowAlpha);
      emaFastSeries.update({ time: currentBar.time, value: emaFastLive });
      emaSlowSeries.update({ time: currentBar.time, value: emaSlowLive });
    }
    chart.timeScale().fitContent();
    $("chartLoading").hidden = chartBars.length > 0;
    if (!chartBars.length) {
      $("chartLoading").textContent = "Belum ada candle historis untuk market ini. Pair mungkin belum memiliki transaksi terbaru; tunggu trade pertama atau pilih market lain.";
    }
    $("chartUpdatedAt").textContent = "Historical OHLC · " + (history.exchange || "Indodax") + " · " + localTime(Math.floor(Date.now() / 1000));
    if (!(lastPrice > 0) && chartBars.length) {
      lastPrice = number(chartBars[chartBars.length - 1].close);
      $("lastPrice").textContent = IDR.format(lastPrice);
      $("chartLastTrade").textContent = PRICE.format(lastPrice);
      $("lastPriceLabel").textContent = "LAST CLOSE";
      $("lastPriceMove").textContent = "Historical close · waiting for live tick";
      $("lastPriceMove").className = "price-move";
      $("chartEstimatedQty").textContent = $("estimatedQuantity").textContent;
    }
    if (lastPrice > 0) updateReferencePreview();
  } catch (error) {
    if (requestId !== chartLoadSequence) return;
    $("chartLoading").hidden = false;
    $("chartLoading").textContent = "Chart gagal dimuat: " + error.message;
  }
}

function updateCandle(tick) {
  if (!candlesSeries || tick.pair !== chartPair) return;
  const seconds = INTERVAL_SECONDS[chartInterval] || 60;
  const barTime = Math.floor(tick.timestamp / seconds) * seconds;
  if (currentBar && barTime < currentBar.time) return;

  if (!currentBar || barTime > currentBar.time) {
    if (currentBar) {
      chartBars.push(currentBar);
      if (chartBars.length > 240) chartBars = chartBars.slice(-240);
      if (emaFastLive !== null) emaFastBase = emaFastLive;
      if (emaSlowLive !== null) emaSlowBase = emaSlowLive;
    }
    currentBar = {
      time: barTime,
      open: tick.price,
      high: tick.price,
      low: tick.price,
      close: tick.price,
    };
  } else {
    currentBar.high = Math.max(currentBar.high, tick.price);
    currentBar.low = Math.min(currentBar.low, tick.price);
    currentBar.close = tick.price;
  }

  candlesSeries.update({ ...currentBar });
  $("chartLoading").hidden = true;
  const fastAlpha = 2 / 6;
  const slowAlpha = 2 / 14;
  emaFastLive = emaFastBase === null ? tick.price : tick.price * fastAlpha + emaFastBase * (1 - fastAlpha);
  emaSlowLive = emaSlowBase === null ? tick.price : tick.price * slowAlpha + emaSlowBase * (1 - slowAlpha);
  emaFastSeries.update({ time: barTime, value: emaFastLive });
  emaSlowSeries.update({ time: barTime, value: emaSlowLive });
  const change = currentBar.open > 0 ? ((tick.price / currentBar.open) - 1) * 100 : 0;
  $("chartCandleChange").textContent = percent(change);
  $("chartCandleChange").className = change > 0 ? "positive" : change < 0 ? "negative" : "";
}

function updateLastPrice(tick) {
  lastPrice = tick.price;
  $("lastPrice").textContent = IDR.format(tick.price);
  $("lastPriceLabel").textContent = "LAST TRADE";
  $("chartLastTrade").textContent = PRICE.format(tick.price);
  $("lastPriceLabel").textContent = "LAST TRADE";
  $("lastTickTime").textContent = "Last tick " + localTime(tick.timestamp);
  const previousClose = chartBars.length ? chartBars[chartBars.length - 1].close : 0;
  const move = previousClose > 0 ? (tick.price / previousClose - 1) * 100 : 0;
  $("lastPriceMove").textContent = previousClose > 0 ? percent(move) + " vs previous candle" : "Latest market trade";
  $("lastPriceMove").className = "price-move " + (move > 0 ? "positive" : move < 0 ? "negative" : "");
  $("chartUpdatedAt").textContent = "Live market trade · " + localTime(tick.timestamp);
  updateCandle(tick);
  updateReferencePreview();
}

function renderTape() {
  const body = $("marketTapeRows");
  body.replaceChildren();
  if (!recentTrades.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.className = "tape-empty";
    cell.textContent = "Menunggu data transaksi...";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  recentTrades.slice(0, 8).forEach((trade) => {
    const row = document.createElement("tr");
    const side = document.createElement("td");
    side.textContent = trade.side.toUpperCase();
    side.className = trade.side === "buy" ? "tape-buy" : "tape-sell";
    const price = document.createElement("td");
    price.textContent = PRICE.format(trade.price);
    const volume = document.createElement("td");
    volume.textContent = QTY.format(trade.baseVolume);
    const time = document.createElement("td");
    time.textContent = localTime(trade.timestamp).replace(" WIB", "");
    row.append(side, price, volume, time);
    body.appendChild(row);
  });
}

function onMarketTick(tick) {
  if (tick.pair !== $("chartPairSelect").value) return;
  ticksSeen += 1;
  $("marketTickCount").textContent = ticksSeen.toLocaleString("id-ID") + " ticks";
  updateLastPrice(tick);
  recentTrades.unshift(tick);
  recentTrades = recentTrades.slice(0, 12);
  renderTape();
}

function setFeedState(message, state) {
  const badge = $("marketFeedState");
  badge.className = "feed-state " + (state || "");
  badge.lastChild.textContent = message;
  const readiness = $("publicFeedReadiness");
  readiness.textContent = message;
  readiness.className = state === "connected" ? "readiness-ok" : state === "error" ? "readiness-blocked" : "readiness-pending";
  const hero = $("liveWorkspaceStatus");
  const dot = hero.querySelector(".status-dot");
  dot.className = "status-dot " + (state === "connected" ? "status-ok" : state === "error" ? "status-error" : "status-wait");
  hero.lastChild.textContent = state === "connected" ? "Public feed connected" : state === "error" ? "Market feed unavailable" : "Connecting to Indodax";
}

function stopTickFeed(message = "Disconnected") {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (pingTimer) clearInterval(pingTimer);
  reconnectTimer = null;
  pingTimer = null;
  tickChannel = "";
  tickPair = "";
  tickOffset = null;
  lastSequence = 0;
  const socket = tickSocket;
  tickSocket = null;
  if (socket && socket.readyState < WebSocket.CLOSING) {
    try { socket.close(1000, "Market pair changed"); } catch {}
  }
  setFeedState(message, "");
}

function scheduleReconnect() {
  if (!tickChannel || reconnectTimer) return;
  const delay = Math.min(30000, 1000 * (2 ** Math.min(reconnectAttempt, 5)));
  reconnectAttempt += 1;
  setFeedState("Reconnecting", "reconnecting");
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (tickChannel) connectTickSocket();
  }, delay);
}

function consumePublication(publication) {
  if (!publication) return;
  if (Number.isFinite(Number(publication.offset))) tickOffset = Number(publication.offset);
  const rows = Array.isArray(publication.data)
    ? publication.data
    : Array.isArray(publication.data?.data) ? publication.data.data : [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const pairId = String(row[0] || "").toLowerCase();
    const pair = marketPairById.get(pairId)?.pair || "";
    const timestamp = Number(row[1]);
    const sequence = Number(row[2]);
    const side = String(row[3] || "").toLowerCase();
    const price = Number(row[4]);
    const quoteVolume = Number(row[5] || 0);
    const baseVolume = Number(row[6] || 0);
    if (pairId !== tickPair || !pair || !Number.isSafeInteger(timestamp) ||
        !Number.isSafeInteger(sequence) || sequence <= lastSequence ||
        !Number.isFinite(price) || price <= 0) continue;
    lastSequence = sequence;
    onMarketTick({ pair, timestamp, sequence, side, price, quoteVolume, baseVolume });
  }
}

function connectTickSocket() {
  if (!tickChannel) return;
  if (tickSocket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(tickSocket.readyState)) return;
  setFeedState("Connecting", "reconnecting");
  let socket;
  try {
    socket = new WebSocket("wss://ws3.indodax.com/ws/");
  } catch {
    setFeedState("Connection unavailable", "error");
    scheduleReconnect();
    return;
  }
  tickSocket = socket;
  socket.onopen = () => {
    if (tickSocket !== socket) return;
    socket.send(JSON.stringify({ params: { token: INDODAX_WS_TOKEN }, id: 1 }));
    setFeedState("Authenticating", "reconnecting");
  };
  socket.onmessage = (event) => {
    if (tickSocket !== socket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.id === 1) {
      if (message.error) {
        setFeedState("Authentication failed", "error");
        socket.close();
        return;
      }
      const params = { channel: tickChannel };
      if (tickOffset !== null) {
        params.recover = true;
        params.offset = tickOffset;
      }
      socket.send(JSON.stringify({ method: 1, params, id: 2 }));
      return;
    }
    if (message.id === 2 && message.result) {
      const result = message.result;
      if (Array.isArray(result.publications)) {
        result.publications.forEach(consumePublication);
      }
      if (Number.isFinite(Number(result.offset))) tickOffset = Number(result.offset);
      reconnectAttempt = 0;
      setFeedState("Connected", "connected");
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (tickSocket === socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ method: 7, id: 3 }));
        }
      }, 25000);
      return;
    }
    if (message.result?.channel === tickChannel) consumePublication(message.result.data);
  };
  socket.onerror = () => {
    if (tickSocket === socket) setFeedState("Connection interrupted", "reconnecting");
    try { socket.close(); } catch {}
  };
  socket.onclose = () => {
    if (tickSocket !== socket) return;
    tickSocket = null;
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    if (tickChannel) scheduleReconnect();
    else setFeedState("Disconnected", "");
  };
}

function startTickFeed(pair) {
  const normalized = String(pair || "").toUpperCase();
  const pairId = marketPairBySymbol.get(normalized)?.id || normalized.toLowerCase();
  const channel = "market:trade-activity-" + pairId;
  if (tickChannel === channel) {
    if (!tickSocket && !reconnectTimer) connectTickSocket();
    return;
  }
  stopTickFeed("Switching market");
  tickPair = pairId;
  tickChannel = channel;
  tickOffset = null;
  lastSequence = 0;
  reconnectAttempt = 0;
  connectTickSocket();
}

function setMarketPair(pair) {
  const requested = String(pair || "BTCIDR").toUpperCase();
  const normalized = marketPairBySymbol.has(requested) ? requested : DEFAULTS.pair;
  $("setupPair").value = normalized;
  $("chartPairSelect").value = normalized;
  chartPair = normalized;
  lastPrice = 0;
  $("lastPrice").textContent = "—";
  $("chartLastTrade").textContent = "—";
  $("lastPriceMove").textContent = "Loading market...";
  $("lastPriceMove").className = "price-move";
  $("lastPriceLabel").textContent = "LAST CLOSE";
  $("lastTickTime").textContent = "Last tick —";
  $("chartCandleChange").textContent = "—";
  $("chartCandleChange").className = "";
  recentTrades = [];
  ticksSeen = 0;
  $("marketTickCount").textContent = "0 ticks";
  renderTape();
  updateSelectedMarketMeta();
  updateReferencePreview();
  loadChartHistory();
  startTickFeed(normalized);
  markSettingsDirty();
}

function setTimeframe(interval) {
  if (!INTERVAL_SECONDS[interval]) return;
  if ($("setupStrategy").value === "scalping" && !["1m", "5m"].includes(interval)) return;
  $("setupInterval").value = interval;
  updateTimeframeButtons(interval);
  loadChartHistory();
  markSettingsDirty();
}

function bindEvents() {
  $("liveSetupForm").addEventListener("submit", saveSettings);
  $("resetLiveSetup").addEventListener("click", resetSettings);
  $("reviewLiveSetup").addEventListener("click", () => {
    $("setupReviewMessage").textContent = "Current setup: " +
      pairLabel($("setupPair").value) + " · " +
      (STRATEGIES[$("setupStrategy").value] || $("setupStrategy").value) + " · " +
      $("setupInterval").value + " · order " + IDR.format(number($("setupOrderSize").value)) +
      ". Live execution remains disabled until account and risk services are connected.";
    $("setupReviewMessage").hidden = false;
    $("liveSetupForm").scrollIntoView({ behavior: "smooth", block: "start" });
    $("setupStrategy").focus({ preventScroll: true });
  });
  $("refreshLiveChart").addEventListener("click", () => loadChartHistory());
  $("setupPair").addEventListener("change", () => setMarketPair($("setupPair").value));
  $("chartPairSelect").addEventListener("change", () => setMarketPair($("chartPairSelect").value));
  $("marketSearch").addEventListener("input", updateMarketPairOptions);
  $("setupInterval").addEventListener("change", () => setTimeframe($("setupInterval").value));
  $("setupStrategy").addEventListener("change", () => {
    const previousInterval = $("setupInterval").value;
    updateStrategyHelp();
    if (previousInterval !== $("setupInterval").value) setTimeframe($("setupInterval").value);
    else markSettingsDirty();
  });
  $("setupRiskModel").addEventListener("change", () => {
    updateRiskModelFields();
    markSettingsDirty();
  });
  document.querySelectorAll("#liveSetupForm input, #liveSetupForm select").forEach((field) => {
    field.addEventListener("input", () => {
      if (field.id !== "setupPair" && field.id !== "setupInterval" &&
          field.id !== "setupStrategy" && field.id !== "setupRiskModel") markSettingsDirty();
    });
  });
  document.querySelectorAll("[data-interval]").forEach((button) => {
    button.addEventListener("click", () => setTimeframe(button.dataset.interval));
  });
  window.addEventListener("beforeunload", () => stopTickFeed("Page closed"));
}

async function initialize() {
  bindEvents();
  ensureChart();
  await loadMarketPairs();
  loadSavedSettings();
  updateStrategyHelp();
  updateRiskModelFields();
  updateReferencePreview();
  await loadChartHistory();
  startTickFeed($("setupPair").value);
}

document.addEventListener("DOMContentLoaded", initialize);
