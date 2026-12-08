const PAIR_LABELS = { BTCIDR: "BTC/IDR", ETHIDR: "ETH/IDR", SOLIDR: "SOL/IDR" };
const INTERVAL_LABELS = {
  "1m": "1 menit", "5m": "5 menit", "15m": "15 menit",
  "30m": "30 menit", "1h": "1 jam", "4h": "4 jam", "1d": "1 hari",
};
const $ = (id) => document.getElementById(id);

function number(value, digits = 2) {
  return Number.isFinite(value)
    ? value.toLocaleString("id-ID", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "—";
}

function percent(value) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : "") + number(value) + "%";
}

function metricClass(value) {
  return Number.isFinite(value) ? (value > 0 ? "metric-positive" : value < 0 ? "metric-negative" : "") : "";
}

function setStatus(message, state = "") {
  $("optimizerStatus").textContent = message;
  $("optimizerStatus").className = "run-status" + (state ? " " + state : "");
}

function renderComparison(result) {
  const variants = result.variants || [];
  const rows = [
    ["Closed trades", (v) => String(v.total_trades)],
    ["Signals generated", (v) => String(v.signals_generated)],
    ["Win rate", (v) => v.metrics.win_rate === null ? "—" : number(v.metrics.win_rate) + "%"],
    ["Average net / trade", (v) => percent(v.metrics.avg_net_pct), (v) => metricClass(v.metrics.avg_net_pct)],
    ["Average gross R", (v) => Number.isFinite(v.metrics.avg_r) ? number(v.metrics.avg_r) + "R" : "—", (v) => metricClass(v.metrics.avg_r)],
    ["Total net return", (v) => percent(v.metrics.total_net_pct), (v) => metricClass(v.metrics.total_net_pct)],
    ["Profit factor", (v) => v.metrics.profit_factor === null ? (v.total_trades ? "∞" : "—") : number(v.metrics.profit_factor)],
    ["Max drawdown", (v) => number(v.metrics.max_drawdown_pct) + "%"],
  ];

  const body = $("comparisonRows");
  body.replaceChildren();
  for (const [label, formatter, classer] of rows) {
    const row = document.createElement("tr");
    const heading = document.createElement("td");
    heading.textContent = label;
    row.appendChild(heading);
    for (const variant of variants) {
      const cell = document.createElement("td");
      cell.textContent = formatter(variant);
      if (classer) cell.className = classer(variant);
      row.appendChild(cell);
    }
    body.appendChild(row);
  }

  const highest = variants
    .filter((variant) => variant.total_trades > 0 && Number.isFinite(variant.metrics.total_net_pct))
    .slice()
    .sort((a, b) => b.metrics.total_net_pct - a.metrics.total_net_pct)[0];
  $("highestResult").textContent = highest
    ? "Net return tertinggi pada sampel: " + highest.name + " (" + percent(highest.metrics.total_net_pct) + ")"
    : "Belum ada closed trade untuk dibandingkan";

  $("sampleWarning").hidden = !variants.some((variant) => variant.total_trades < 30);
  renderVariantCards(variants);
}

function renderVariantCards(variants) {
  const container = $("variantCards");
  container.replaceChildren();

  for (const variant of variants) {
    const metrics = variant.metrics;
    const card = document.createElement("article");
    card.className = "variant-card";

    const title = document.createElement("h3");
    title.textContent = variant.name;
    const description = document.createElement("p");
    description.className = "variant-description";
    description.textContent = variant.description;

    const kpis = document.createElement("div");
    kpis.className = "variant-kpis";

    const items = [
      ["Win rate", metrics.win_rate === null ? "—" : number(metrics.win_rate) + "%", null],
      ["Total net", percent(metrics.total_net_pct), metricClass(metrics.total_net_pct)],
      ["Profit factor", metrics.profit_factor === null ? (variant.total_trades ? "∞" : "—") : number(metrics.profit_factor), null],
      ["Max drawdown", number(metrics.max_drawdown_pct) + "%", null],
    ];

    for (const [label, value, className] of items) {
      const item = document.createElement("div");
      item.className = "variant-kpi";
      const name = document.createElement("span");
      name.textContent = label;
      const strong = document.createElement("strong");
      strong.textContent = value;
      if (className) strong.className = className.replace("metric-", "");
      item.append(name, strong);
      kpis.appendChild(item);
    }

    const sample = document.createElement("p");
    sample.className = "variant-sample" + (variant.total_trades < 30 ? " low" : "");
    sample.textContent = variant.total_trades < 30
      ? variant.total_trades + " closed trade · sampel kecil, belum layak dijadikan kesimpulan."
      : variant.total_trades + " closed trade · tetap perlu validasi out-of-sample.";
    if (variant.open_position) sample.textContent += " Ada posisi terbuka di akhir data.";
    if (variant.pending_entry) sample.textContent += " Ada sinyal yang masih menunggu entry.";

    card.append(title, description, kpis, sample);
    container.appendChild(card);
  }
}

function renderResult(result) {
  $("optimizerResults").hidden = false;
  $("optimizerResultTitle").textContent =
    (PAIR_LABELS[result.pair] || result.pair) + " · " + (INTERVAL_LABELS[result.interval] || result.interval);
  $("optimizerResultMeta").textContent =
    result.effective_days + " hari data · " +
    result.bars_tested.toLocaleString("id-ID") + " candles · fee beli " +
    number(result.fee_buy_pct) + "% · fee jual " + number(result.fee_sell_pct) +
    "% · " + new Date(result.generated_at).toLocaleString("id-ID");
  renderComparison(result);
}

async function runComparison(event) {
  event.preventDefault();

  const payload = {
    pair: $("optimizerPair").value,
    interval: $("optimizerInterval").value,
    days: Number($("optimizerDays").value),
    fee_buy_pct: Number($("optimizerFeeBuy").value),
    fee_sell_pct: Number($("optimizerFeeSell").value),
  };

  if (![payload.fee_buy_pct, payload.fee_sell_pct].every((value) =>
    Number.isFinite(value) && value >= 0 && value <= 5
  )) {
    setStatus("Fee beli dan jual harus berada antara 0% dan 5%.", "error");
    return;
  }

  $("optimizerResults").hidden = true;
  $("runOptimizer").disabled = true;
  $("runOptimizer").textContent = "Comparing...";
  setStatus("Mengunduh candle Indodax satu kali, lalu menjalankan tiga varian strategi...");

  try {
    const response = await fetch("/api/backtest/compare", {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Perbandingan strategi gagal.");
    renderResult(result);
    setStatus(
      "Perbandingan selesai: " + result.variants.map((variant) =>
        variant.name + " " + variant.total_trades + " trade"
      ).join(" · ") + " dari " + result.bars_tested.toLocaleString("id-ID") + " candle.",
      "success"
    );
  } catch (error) {
    setStatus(error.message || "Terjadi kesalahan saat membandingkan strategi.", "error");
  } finally {
    $("runOptimizer").disabled = false;
    $("runOptimizer").textContent = "▶ Compare strategies";
  }
}

function boot() {
  $("optimizerForm").addEventListener("submit", runComparison);
}

boot();