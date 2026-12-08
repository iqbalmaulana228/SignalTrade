const PAIRS = { BTCIDR: "BTC/IDR", ETHIDR: "ETH/IDR", SOLIDR: "SOL/IDR" };
const INTERVALS = {
  "1m": "1 menit", "5m": "5 menit", "15m": "15 menit",
  "30m": "30 menit", "1h": "1 jam", "4h": "4 jam", "1d": "1 hari",
};
const money = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 });
const pct = (value) => Number.isFinite(value) ? (value >= 0 ? "+" : "") + value.toFixed(2) + "%" : "-";
const $ = (id) => document.getElementById(id);
let latestResult = null;
let equityChart = null;
let equitySeries = null;

function setStatus(message, state = "") {
  $("runStatus").textContent = message;
  $("runStatus").className = "run-status" + (state ? " " + state : "");
}

function createEquityChart() {
  const lib = window.LightweightCharts;
  if (!lib || typeof lib.createChart !== "function") return false;
  equityChart = lib.createChart($("equityChart"), {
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
    rightPriceScale: { borderColor: "#e5eaf0" },
    timeScale: { borderColor: "#e5eaf0", timeVisible: true, secondsVisible: false },
    localization: { locale: "id-ID" },
  });
  equitySeries = equityChart.addSeries(lib.LineSeries, {
    color: "#174ea6",
    lineWidth: 2,
    title: "Net return",
    priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    lastValueVisible: true,
    priceLineVisible: true,
  });
  return true;
}

function setMetric(id, value, className = "") {
  const node = $(id);
  node.textContent = value;
  node.className = className;
}

function renderMetrics(result) {
  const stats = result.metrics;
  setMetric("mTrades", String(result.total_trades));
  if (result.signal_diagnostics) {
    const d = result.signal_diagnostics;
    $("mSignals").textContent = "Signals " + result.signals_generated +
      " · trend bars " + d.trend_aligned_bars +
      " · MACD crosses " + d.macd_bullish_crosses +
      " · cost rejects " + d.rejected_by_cost_model;
  } else {
    $("mSignals").textContent = "Signals generated: " + result.signals_generated;
  }
  setMetric("mWinRate", stats.win_rate === null ? "-" : stats.win_rate.toFixed(2) + "%");
  setMetric("mAvgR", stats.avg_r === null ? "-" : (stats.avg_r >= 0 ? "+" : "") + stats.avg_r.toFixed(2) + "R");
  setMetric("mNet", pct(stats.total_net_pct), stats.total_net_pct > 0 ? "positive" : stats.total_net_pct < 0 ? "negative" : "");
  setMetric("mProfitFactor", stats.profit_factor === null ? (stats.trades ? "∞" : "-") : stats.profit_factor.toFixed(2));
  setMetric("mDrawdown", stats.max_drawdown_pct.toFixed(2) + "%", stats.max_drawdown_pct > 0 ? "negative" : "");
}

function renderEquity(result) {
  const points = result.equity_curve || [];
  if (points.length) {
    equitySeries.setData(points);
    equityChart.timeScale().fitContent();
    $("equitySummary").textContent = points.length + " closed trades · cumulative net " + pct(points[points.length - 1].value);
  } else {
    equitySeries.setData([]);
    $("equitySummary").textContent = "Belum ada closed trade untuk membentuk kurva equity.";
  }
}

function renderPositionNotes(result) {
  const container = $("positionNotes");
  container.replaceChildren();

  if (result.open_position) {
    const item = document.createElement("div");
    item.className = "position-note open";
    const title = document.createElement("strong");
    title.textContent = "Posisi masih terbuka pada akhir data";
    const detail = document.createElement("p");
    const p = result.open_position;
    detail.textContent = result.strategy === "ema200_macd_structured"
      ? "Entry rata-rata " + money.format(p.entry) + " · " + (p.legs || 0) +
        "/3 tranche · SL " + money.format(p.stop_loss) + " · target " +
        money.format(p.target) + " (" + p.target_r + "R). Tidak dihitung sebagai closed trade."
      : "Entry " + money.format(p.entry) + " · SL " + money.format(p.stop_loss)
        + " · TP1 " + money.format(p.tp1) + " · TP2 " + money.format(p.tp2)
        + " · TP1 " + (p.tp1_hit ? "sudah tercapai" : "belum tercapai")
        + ". Tidak dihitung sebagai closed trade.";
    item.append(title, detail);
    container.appendChild(item);
  }

  if (result.pending_entry) {
    const item = document.createElement("div");
    item.className = "position-note pending";
    const title = document.createElement("strong");
    title.textContent = "Sinyal menunggu entry";
    const detail = document.createElement("p");
    const p = result.pending_entry;
    detail.textContent = p.signal_time + " · Entry " +
      money.format(p.entry ?? p.entry_high) + " · " +
      (p.leg ? "tranche " + p.leg : "menunggu fill") +
      " · " + p.bars_waited + " candle sudah berlalu.";
    item.append(title, detail);
    container.appendChild(item);
  }

  if (!result.open_position && !result.pending_entry) {
    const item = document.createElement("div");
    item.className = "position-note empty";
    const title = document.createElement("strong");
    title.textContent = "Tidak ada posisi terbuka";
    const detail = document.createElement("p");
    detail.textContent = "Tidak ada posisi atau sinyal entry yang masih menunggu pada akhir periode historis.";
    item.append(title, detail);
    container.appendChild(item);
  }
}

function addCell(row, text, className = "") {
  const cell = document.createElement("td");
  cell.textContent = text;
  if (className) cell.className = className;
  row.appendChild(cell);
}

function renderTrades(result) {
  const body = $("tradeRows");
  body.replaceChildren();
  const trades = result.trades || [];
  $("tradeCount").textContent = result.total_trades + " closed trade · tabel dan CSV menampilkan maksimal 150 trade terbaru.";

  if (!trades.length) {
    const row = document.createElement("tr");
    addCell(row, "Belum ada trade tertutup pada periode ini.", "empty-cell");
    body.appendChild(row);
    return;
  }

  for (const trade of trades.slice().reverse()) {
    const row = document.createElement("tr");
    addCell(row, trade.entry_time.replace("T", " ").replace("+07:00", ""));
    addCell(row, trade.exit_time.replace("T", " ").replace("+07:00", ""));
    addCell(row, PAIRS[trade.symbol] || trade.symbol);
    addCell(row, money.format(trade.fill));
    const exits = trade.exits.map((exit) =>
      exit.reason + " " + (exit.fraction * 100).toFixed(0) + "% @ " + money.format(exit.price)
    ).join(" + ");
    addCell(row, exits);
    addCell(row, (trade.gross_r >= 0 ? "+" : "") + trade.gross_r.toFixed(2) + "R",
      trade.gross_r >= 0 ? "positive" : "negative");
    addCell(row, pct(trade.net_pct), trade.net_pct > 0 ? "positive" : "negative");
    body.appendChild(row);
  }
}

function renderRules(settings) {
  const structured = settings.strategy === "structured_ema200_macd";
  const rules = structured ? [
    ["Trend context", settings.higher_timeframe + " EMA " + settings.higher_ema_period],
    ["Entry chart", "MACD " + settings.macd],
    ["MACD filter", settings.macd_zero_line_filter],
    ["Maximum entries", String(settings.max_entries) + " equal-notional tranches"],
    ["Entry improvement", "Each new leg below prior leg"],
    ["Target", settings.first_two_target_r + "R (1–2 legs) / " + settings.third_target_r + "R (3 legs)"],
    ["Stop", settings.stop],
    ["Buy fee", settings.fee_buy_pct.toFixed(2) + "%"],
    ["Sell fee", settings.fee_sell_pct.toFixed(2) + "%"],
    ["Slippage per side", settings.slippage_pct.toFixed(2) + "%"],
  ] : [
    ["EMA crossover", settings.ema_fast + " / " + settings.ema_slow],
    ["RSI range", settings.rsi_min + "–" + settings.rsi_max],
    ["Volume filter", settings.volume_multiplier + "× MA" + settings.volume_lookback],
    ["ATR period", String(settings.atr_period)],
    ["Entry window", settings.max_fill_bars + " candles"],
    ["TP1 exit", settings.tp1_partial_exit * 100 + "% position"],
    ["Buy fee", settings.fee_buy_pct.toFixed(2) + "%"],
    ["Sell fee", settings.fee_sell_pct.toFixed(2) + "%"],
    ["Slippage per side", settings.slippage_pct.toFixed(2) + "%"],
  ];
  const container = $("strategyRules");
  container.replaceChildren();
  for (const rule of rules) {
    const item = document.createElement("div");
    item.className = "rule-item";
    const name = document.createElement("span");
    name.textContent = rule[0];
    const value = document.createElement("strong");
    value.textContent = rule[1];
    item.append(name, value);
    container.appendChild(item);
  }
}

function renderResult(result) {
  latestResult = result;
  $("results").hidden = false;
  $("resultTitle").textContent = (PAIRS[result.pair] || result.pair) + " · " + INTERVALS[result.interval] + " · " + (result.strategy_name || "Baseline");
  $("resultMeta").textContent = result.effective_days + " hari data · " + result.bars_tested.toLocaleString("id-ID")
    + " candles · dibuat " + new Date(result.generated_at).toLocaleString("id-ID");
  renderMetrics(result);
  renderEquity(result);
  renderPositionNotes(result);
  renderTrades(result);
  renderRules(result.settings);
  $("exportCsv").disabled = !(result.trades || []).length;
}

async function runBacktest(event) {
  event.preventDefault();
  const payload = {
    pair: $("pair").value,
    interval: $("interval").value,
    days: Number($("days").value),
    strategy: $("strategy").value,
    fee_buy_pct: Number($("feeBuy").value),
    fee_sell_pct: Number($("feeSell").value),
    slippage_pct: Number($("slippage").value),
  };

  if (![payload.fee_buy_pct, payload.fee_sell_pct, payload.slippage_pct].every((value) =>
    Number.isFinite(value) && value >= 0 && value <= 5
  )) {
    setStatus("Fee beli, fee jual, dan slippage harus berada antara 0% dan 5%.", "error");
    return;
  }

  $("results").hidden = true;
  latestResult = null;
  $("runBacktest").disabled = true;
  $("runBacktest").textContent = "Running...";
  setStatus("Mengunduh candle historis Indodax dan menjalankan simulasi...");
  try {
    const response = await fetch("/api/backtest/run", {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Backtest gagal dijalankan.");
    renderResult(result);
    const clampNote = result.effective_days < result.requested_days
      ? " Periode dibatasi dari " + result.requested_days + " menjadi " + result.effective_days + " hari agar jumlah candle aman diproses."
      : "";
    setStatus("Backtest selesai: " + result.total_trades + " closed trade dari "
      + result.bars_tested.toLocaleString("id-ID") + " candle." + clampNote, "success");
  } catch (error) {
    setStatus(error.message || "Terjadi kesalahan saat backtest.", "error");
  } finally {
    $("runBacktest").disabled = false;
    $("runBacktest").textContent = "▶ Run backtest";
  }
}

function escapeCsv(value) {
  const text = String(value ?? "");
  return '"' + text.replaceAll('"', '""') + '"';
}

function exportCsv() {
  if (!latestResult || !latestResult.trades || !latestResult.trades.length) return;
  const rows = [[
    "pair", "signal_time", "entry_time", "exit_time", "entry_price",
    "stop_loss", "tp1", "tp2", "exits", "gross_r", "net_pct",
  ]];
  for (const trade of latestResult.trades) {
    rows.push([
      trade.symbol, trade.signal_time, trade.entry_time, trade.exit_time,
      trade.fill, trade.stop_loss, trade.tp1, trade.tp2,
      trade.exits.map((exit) => exit.reason + "@" + exit.price + "x" + exit.fraction).join("; "),
      trade.gross_r, trade.net_pct,
    ]);
  }
  const csv = "\uFEFF" + rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "signaltrade-backtest-" + latestResult.pair + "-" + latestResult.interval + ".csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

function updateStrategyControls() {
  const strategy = $("strategy").value;
  const structured = strategy === "ema200_macd_structured";
  $("interval").querySelectorAll("option").forEach((option) => {
    option.disabled = structured && !["5m", "15m", "30m"].includes(option.value);
  });
  if (structured && !["5m", "15m", "30m"].includes($("interval").value)) {
    $("interval").value = "5m";
  }
}

function boot() {
  if (!createEquityChart()) {
    setStatus("Library chart tidak berhasil dimuat. Muat ulang halaman.", "error");
    return;
  }
  $("strategy").addEventListener("change", updateStrategyControls);
  updateStrategyControls();
  $("backtestForm").addEventListener("submit", runBacktest);
  $("exportCsv").addEventListener("click", exportCsv);
}

boot();