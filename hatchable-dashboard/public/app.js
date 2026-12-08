const PAIR_LABELS = { BTCIDR: "BTC/IDR", ETHIDR: "ETH/IDR", SOLIDR: "SOL/IDR" };
const INTERVAL_LABELS = {
  "1m": "1 menit", "5m": "5 menit", "15m": "15 menit", "30m": "30 menit",
  "1h": "1 jam", "4h": "4 jam", "1d": "1 hari",
};
const money = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 });
const $ = (id) => document.getElementById(id);
let chart;
let candlesSeries;
let ema9Series;
let ema21Series;
let volumeSeries;
let activeInterval = "5m";
let currentChartKey = "";

function pairLabel(pair) {
  return PAIR_LABELS[pair] || pair;
}

function calculateEma(rows, period) {
  const alpha = 2 / (period + 1);
  let previous = null;
  return rows.map((row) => {
    previous = previous === null ? row.close : row.close * alpha + previous * (1 - alpha);
    return { time: row.time, value: previous };
  });
}

function setStatus(message, error = false) {
  $("chartStatus").textContent = message;
  $("chartStatus").style.color = error ? "#c43d4b" : "";
}

function createMarketChart() {
  const lib = window.LightweightCharts;
  if (!lib || typeof lib.createChart !== "function") {
    setStatus("Library chart tidak berhasil dimuat.", true);
    return false;
  }

  chart = lib.createChart($("marketChart"), {
    autoSize: true,
    layout: {
      background: { type: lib.ColorType.Solid, color: "#ffffff" },
      textColor: "#667085",
      fontFamily: "Inter, system-ui, sans-serif",
      attributionLogo: true,
    },
    grid: {
      vertLines: { color: "#f1f3f6" },
      horzLines: { color: "#f1f3f6" },
    },
    crosshair: { mode: lib.CrosshairMode.Normal },
    rightPriceScale: { borderColor: "#e5eaf0", scaleMargins: { top: 0.08, bottom: 0.22 } },
    timeScale: { borderColor: "#e5eaf0", timeVisible: true, secondsVisible: false },
    localization: { locale: "id-ID" },
  });

  candlesSeries = chart.addSeries(lib.CandlestickSeries, {
    upColor: "#16a36a",
    downColor: "#dc4555",
    borderVisible: false,
    wickUpColor: "#16a36a",
    wickDownColor: "#dc4555",
    priceFormat: { type: "price", precision: 8, minMove: 0.00000001 },
  });
  ema9Series = chart.addSeries(lib.LineSeries, {
    color: "#2563eb", lineWidth: 2, title: "EMA 9",
    priceLineVisible: false, lastValueVisible: true,
  });
  ema21Series = chart.addSeries(lib.LineSeries, {
    color: "#d97706", lineWidth: 2, title: "EMA 21",
    priceLineVisible: false, lastValueVisible: true,
  });
  volumeSeries = chart.addSeries(lib.HistogramSeries, {
    priceScaleId: "volume",
    priceFormat: { type: "volume" },
    priceLineVisible: false,
    lastValueVisible: false,
    base: 0,
  });
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

  return true;
}

function renderCandles(rows, pair, interval) {
  candlesSeries.setData(rows.map(({ time, open, high, low, close }) => ({
    time, open, high, low, close,
  })));
  ema9Series.setData(calculateEma(rows, 9));
  ema21Series.setData(calculateEma(rows, 21));
  volumeSeries.setData(rows.map((row) => ({
    time: row.time,
    value: Number.isFinite(row.volume) ? row.volume : 0,
    color: row.close >= row.open ? "rgba(22,163,106,.28)" : "rgba(220,69,85,.28)",
  })));

  const last = rows[rows.length - 1];
  const previous = rows.length > 1 ? rows[rows.length - 2].close : last.open;
  const change = previous ? ((last.close - previous) / previous) * 100 : 0;
  $("pricePair").textContent = pairLabel(pair);
  $("lastPrice").textContent = "Rp " + money.format(last.close);
  $("priceChange").textContent = (change >= 0 ? "+" : "") + change.toFixed(2) + "% candle terakhir";
  $("priceChange").className = "price-change " + (change >= 0 ? "positive" : "negative");
  $("lastUpdate").textContent = "Candle " + new Date(last.time * 1000).toLocaleString("id-ID");
  $("metricPair").textContent = pairLabel(pair);
  $("metricInterval").textContent = "Timeframe " + INTERVAL_LABELS[interval];
  $("chartStatus").textContent = rows.length + " candle dimuat · " + new Date().toLocaleTimeString("id-ID");
}

async function loadChart() {
  const pair = $("pairSelect").value;
  const interval = activeInterval;
  $("refreshChart").disabled = true;
  $("refreshChart").innerHTML = "<span>↻</span> Loading";
  setStatus("Mengambil data OHLC dari Indodax...");

  try {
    const params = new URLSearchParams({ pair, interval, limit: "160" });
    const response = await fetch("/api/market/candles?" + params.toString(), {
      headers: { accept: "application/json" },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Market data tidak tersedia.");

    const rows = (result.candles || []).filter((row) =>
      Number.isFinite(row.time) && Number.isFinite(row.open) &&
      Number.isFinite(row.high) && Number.isFinite(row.low) &&
      Number.isFinite(row.close)
    );
    if (!rows.length) throw new Error("Belum ada candle untuk pair dan timeframe ini.");

    renderCandles(rows, pair, interval);
    const key = pair + ":" + interval;
    if (key !== currentChartKey) chart.timeScale().fitContent();
    currentChartKey = key;
  } catch (error) {
    setStatus(error.message || "Gagal memuat candle.", true);
  } finally {
    $("refreshChart").disabled = false;
    $("refreshChart").innerHTML = "<span>↻</span> Refresh data";
  }
}

function selectPair(pair) {
  if (!PAIR_LABELS[pair]) return;
  $("pairSelect").value = pair;
  document.querySelectorAll(".watch-row").forEach((button) => {
    button.classList.toggle("active", button.dataset.pair === pair);
  });
  loadChart();
}

function bindControls() {
  $("pairSelect").addEventListener("change", () => selectPair($("pairSelect").value));
  $("refreshChart").addEventListener("click", loadChart);
  document.querySelectorAll("[data-interval]").forEach((button) => {
    button.addEventListener("click", () => {
      activeInterval = button.dataset.interval;
      document.querySelectorAll("[data-interval]").forEach((item) => {
        item.classList.toggle("selected", item === button);
      });
      loadChart();
    });
  });
  document.querySelectorAll("[data-pair]").forEach((button) => {
    button.addEventListener("click", () => selectPair(button.dataset.pair));
  });
}

function boot() {
  if (!createMarketChart()) return;
  bindControls();
  loadChart();
}

boot();