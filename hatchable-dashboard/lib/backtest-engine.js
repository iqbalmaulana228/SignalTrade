const MIN_BARS = 26;
const MAX_FILL_BARS = 6;
const PARTIAL_AT_TP1 = 0.5;
const EMA_FAST = 9;
const EMA_SLOW = 21;
const EMA_SCALP_FAST = 5;
const EMA_SCALP_SLOW = 13;
const RSI_PERIOD = 14;
const RSI_MIN = 40;
const RSI_MAX = 70;
const VOLUME_LOOKBACK = 20;
const VOLUME_MULTIPLIER = 1.5;
const ATR_PERIOD = 14;
const EMA_TREND_PERIOD = 200;
const ADX_PERIOD = 14;

function roundPrice(value) {
  return Number(value.toFixed(8));
}

function formatWib(epochSeconds) {
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(epochSeconds * 1000));
  return local.replace(" ", "T") + "+07:00";
}

function addIndicators(bars) {
  const n = bars.length;
  const emaFast = new Array(n);
  const emaSlow = new Array(n);
  const emaScalpFast = new Array(n);
  const emaScalpSlow = new Array(n);
  const rsi = new Array(n).fill(null);
  const atr = new Array(n);
  const volumeRatio = new Array(n).fill(null);

  const fastAlpha = 2 / (EMA_FAST + 1);
  const slowAlpha = 2 / (EMA_SLOW + 1);
  const scalpFastAlpha = 2 / (EMA_SCALP_FAST + 1);
  const scalpSlowAlpha = 2 / (EMA_SCALP_SLOW + 1);
  const rsiAlpha = 1 / RSI_PERIOD;
  const atrAlpha = 1 / ATR_PERIOD;

  emaFast[0] = bars[0].close;
  emaSlow[0] = bars[0].close;
  emaScalpFast[0] = bars[0].close;
  emaScalpSlow[0] = bars[0].close;
  atr[0] = bars[0].high - bars[0].low;

  let averageGain = null;
  let averageLoss = null;

  for (let i = 1; i < n; i++) {
    const bar = bars[i];
    const previous = bars[i - 1];
    emaFast[i] = bar.close * fastAlpha + emaFast[i - 1] * (1 - fastAlpha);
    emaSlow[i] = bar.close * slowAlpha + emaSlow[i - 1] * (1 - slowAlpha);
    emaScalpFast[i] = bar.close * scalpFastAlpha + emaScalpFast[i - 1] * (1 - scalpFastAlpha);
    emaScalpSlow[i] = bar.close * scalpSlowAlpha + emaScalpSlow[i - 1] * (1 - scalpSlowAlpha);

    const change = bar.close - previous.close;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    if (averageGain === null) {
      averageGain = gain;
      averageLoss = loss;
    } else {
      averageGain = gain * rsiAlpha + averageGain * (1 - rsiAlpha);
      averageLoss = loss * rsiAlpha + averageLoss * (1 - rsiAlpha);
    }
    if (averageLoss === 0) {
      rsi[i] = averageGain === 0 ? null : 100;
    } else {
      const relativeStrength = averageGain / averageLoss;
      rsi[i] = 100 - (100 / (1 + relativeStrength));
    }

    const trueRange = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previous.close),
      Math.abs(bar.low - previous.close)
    );
    atr[i] = trueRange * atrAlpha + atr[i - 1] * (1 - atrAlpha);
  }

  for (let i = VOLUME_LOOKBACK; i < n; i++) {
    let total = 0;
    for (let j = i - VOLUME_LOOKBACK; j < i; j++) total += bars[j].volume;
    const average = total / VOLUME_LOOKBACK;
    volumeRatio[i] = average === 0
      ? (bars[i].volume === 0 ? null : Infinity)
      : bars[i].volume / average;
  }

  return { emaFast, emaSlow, emaScalpFast, emaScalpSlow, rsi, atr, volumeRatio };
}

function addTrendIndicators(bars) {
  const n = bars.length;
  const emaTrend = new Array(n);
  const adx = new Array(n).fill(null);
  if (!n) return { emaTrend, adx };

  const emaAlpha = 2 / (EMA_TREND_PERIOD + 1);
  if (n >= EMA_TREND_PERIOD) {
    let seedTotal = 0;
    for (let i = 0; i < EMA_TREND_PERIOD; i++) seedTotal += bars[i].close;
    emaTrend[EMA_TREND_PERIOD - 1] = seedTotal / EMA_TREND_PERIOD;
    for (let i = EMA_TREND_PERIOD; i < n; i++) {
      emaTrend[i] = bars[i].close * emaAlpha + emaTrend[i - 1] * (1 - emaAlpha);
    }
  }

  let smoothedTr = 0;
  let smoothedPlusDm = 0;
  let smoothedMinusDm = 0;
  let dxCount = 0;
  let dxSum = 0;
  let previousAdx = null;

  for (let i = 1; i < n; i++) {
    const bar = bars[i];
    const previous = bars[i - 1];
    const upMove = bar.high - previous.high;
    const downMove = previous.low - bar.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const trueRange = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previous.close),
      Math.abs(bar.low - previous.close)
    );

    if (i <= ADX_PERIOD) {
      smoothedTr += trueRange;
      smoothedPlusDm += plusDm;
      smoothedMinusDm += minusDm;
    } else {
      smoothedTr = smoothedTr - smoothedTr / ADX_PERIOD + trueRange;
      smoothedPlusDm = smoothedPlusDm - smoothedPlusDm / ADX_PERIOD + plusDm;
      smoothedMinusDm = smoothedMinusDm - smoothedMinusDm / ADX_PERIOD + minusDm;
    }

    if (i >= ADX_PERIOD && smoothedTr > 0) {
      const plusDi = 100 * smoothedPlusDm / smoothedTr;
      const minusDi = 100 * smoothedMinusDm / smoothedTr;
      const diSum = plusDi + minusDi;
      const dx = diSum === 0 ? 0 : 100 * Math.abs(plusDi - minusDi) / diSum;

      if (dxCount < ADX_PERIOD) {
        dxSum += dx;
        dxCount += 1;
        if (dxCount === ADX_PERIOD) {
          previousAdx = dxSum / ADX_PERIOD;
          adx[i] = previousAdx;
        }
      } else {
        previousAdx = (previousAdx * (ADX_PERIOD - 1) + dx) / ADX_PERIOD;
        adx[i] = previousAdx;
      }
    }
  }

  return { emaTrend, adx };
}

export function prepareSignalIndicators(bars) {
  if (!Array.isArray(bars) || bars.length < 1) {
    throw new Error("Candle data is empty.");
  }
  return { ...addIndicators(bars), ...addTrendIndicators(bars) };
}

function buildPlan(close, atrValue, profile = "baseline") {
  if (!Number.isFinite(close) || !Number.isFinite(atrValue) || atrValue <= 0) return null;
  const scalping = profile === "scalping";
  const entryLow = roundPrice(close - (scalping ? 0.15 : 0.3) * atrValue);
  const entryHigh = roundPrice(close + (scalping ? 0.05 : 0.2) * atrValue);
  const stopLoss = roundPrice(close - (scalping ? 1.0 : 1.5) * atrValue);
  const risk = close - stopLoss;
  const tp1 = roundPrice(close + (scalping ? 1.0 : 1.5) * risk);
  const tp2 = roundPrice(close + (scalping ? 2.0 : 3.0) * risk);
  if (risk <= 0 || !(stopLoss < entryLow && entryLow <= entryHigh && entryHigh < tp1 && tp1 < tp2)) {
    return null;
  }
  return { entry_low: entryLow, entry_high: entryHigh, stop_loss: stopLoss, tp1, tp2 };
}

function evaluateAt(symbol, bars, indicators, index, options = {}) {
  if (index < 1 || index >= bars.length) return null;
  const current = indicators;
  const rsi = current.rsi[index];
  const volumeRatio = current.volumeRatio[index];
  const atr = current.atr[index];
  const profile = options.profile || "baseline";
  const fastSeries = profile === "scalping" ? current.emaScalpFast : current.emaFast;
  const slowSeries = profile === "scalping" ? current.emaScalpSlow : current.emaSlow;
  const fast = fastSeries[index];
  const slow = slowSeries[index];
  const previousFast = fastSeries[index - 1];
  const previousSlow = slowSeries[index - 1];

  if (
    rsi === null || Number.isNaN(rsi) ||
    volumeRatio === null || Number.isNaN(volumeRatio) ||
    !Number.isFinite(atr) ||
    !Number.isFinite(fast) || !Number.isFinite(slow) ||
    !Number.isFinite(previousFast) || !Number.isFinite(previousSlow)
  ) return null;

  const bar = bars[index];
  const plan = buildPlan(bar.close, atr, profile);
  const crossedUp = previousFast <= previousSlow && fast > slow;
  const rsiOk = rsi >= (profile === "scalping" ? 45 : RSI_MIN) &&
    rsi <= (profile === "scalping" ? 70 : RSI_MAX);
  const volumeOk = volumeRatio >= (profile === "scalping" ? 1.2 : VOLUME_MULTIPLIER);
  const planOk = plan !== null;
  const trendFilter = options.trendFilter || "none";
  const trendEma = current.emaTrend[index];
  const previousTrendEma = index > 0 ? current.emaTrend[index - 1] : null;
  const trendOk = trendFilter === "none" || (
    index >= EMA_TREND_PERIOD &&
    Number.isFinite(trendEma) &&
    Number.isFinite(previousTrendEma) &&
    bar.close > trendEma &&
    trendEma > previousTrendEma
  );
  const adxMin = Number.isFinite(options.adxMin) ? options.adxMin : 20;
  const adxValue = current.adx[index];
  const adxOk = trendFilter !== "ema200_adx" ||
    (Number.isFinite(adxValue) && adxValue >= adxMin);

  return {
    symbol,
    bar_time: formatWib(bar.time),
    bar_time_epoch: bar.time,
    price: bar.close,
    rsi,
    ema_fast: fast,
    ema_slow: slow,
    volume_ratio: volumeRatio,
    atr,
    trend_ema: Number.isFinite(trendEma) ? trendEma : null,
    adx: Number.isFinite(adxValue) ? adxValue : null,
    crossed_up: crossedUp,
    rsi_ok: rsiOk,
    volume_ok: volumeOk,
    trend_ok: trendOk,
    adx_ok: adxOk,
    ...(
      plan || {
        entry_low: null, entry_high: null, stop_loss: null, tp1: null, tp2: null,
      }
    ),
    plan_ok: planOk,
    is_buy: crossedUp && rsiOk && volumeOk && planOk && trendOk && adxOk,
  };
}

export function evaluateSignalAt(symbol, bars, indicators, index, options = {}) {
  return evaluateAt(symbol, bars, indicators, index, options);
}

function settle(fill, stop, exits, feeBuy, feeSell, slippagePct = 0) {
  const risk = fill - stop;
  const grossR = exits.reduce((sum, exit) => sum + exit.fraction * (exit.price - fill), 0) / risk;
  const executionEntry = fill * (1 + slippagePct);
  const proceeds = exits.reduce(
    (sum, exit) => sum + exit.fraction * exit.price * (1 - slippagePct) * (1 - feeSell),
    0
  );
  const cost = executionEntry * (1 + feeBuy);
  return { gross_r: grossR, net_pct: (proceeds / cost - 1) * 100 };
}

function makeTrade(symbol, position, exitTime, feeBuy, feeSell, slippagePct = 0) {
  const levels = position.levels;
  const result = settle(levels.entry_high, levels.stop_loss, position.exits, feeBuy, feeSell, slippagePct);
  return {
    symbol,
    signal_time: position.signal_time,
    entry_time: position.entry_time,
    entry_time_epoch: position.entry_time_epoch,
    exit_time: formatWib(exitTime),
    exit_time_epoch: exitTime,
    fill: levels.entry_high * (1 + slippagePct),
    stop_loss: levels.stop_loss,
    tp1: levels.tp1,
    tp2: levels.tp2,
    exits: position.exits.map((exit) => ({
      reason: exit.reason, price: exit.price * (1 - slippagePct), fraction: exit.fraction,
    })),
    outcome: position.exits.map((exit) => exit.reason).join(" + "),
    gross_r: result.gross_r,
    net_pct: result.net_pct,
  };
}

function summarize(trades) {
  if (!trades.length) {
    return {
      trades: 0, win_rate: null, avg_r: null, avg_net_pct: null,
      total_net_pct: 0, profit_factor: null, max_drawdown_pct: 0,
    };
  }

  const wins = trades.filter((trade) => trade.net_pct > 0);
  const losses = trades.filter((trade) => trade.net_pct <= 0);
  const grossWin = wins.reduce((sum, trade) => sum + trade.net_pct, 0);
  const grossLoss = -losses.reduce((sum, trade) => sum + trade.net_pct, 0);
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const trade of trades) {
    equity += trade.net_pct;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  return {
    trades: trades.length,
    win_rate: wins.length / trades.length * 100,
    avg_r: trades.reduce((sum, trade) => sum + trade.gross_r, 0) / trades.length,
    avg_net_pct: trades.reduce((sum, trade) => sum + trade.net_pct, 0) / trades.length,
    total_net_pct: equity,
    profit_factor: grossLoss > 0 ? grossWin / grossLoss : null,
    max_drawdown_pct: maxDrawdown,
  };
}

export function runBacktest(symbol, bars, feeBuy = 0, feeSell = 0, options = {}) {
  const trendFilter = options?.trendFilter || "none";
  const adxMin = Number.isFinite(options?.adxMin) ? options.adxMin : 20;
  const slippagePct = Number.isFinite(options?.slippagePct) ? options.slippagePct : 0;
  if (!["none", "ema200", "ema200_adx"].includes(trendFilter)) {
    return { error: "Filter strategi tidak dikenal.", bars_tested: bars?.length || 0 };
  }
  if (!Number.isFinite(slippagePct) || slippagePct < 0 || slippagePct > 0.05) {
    return { error: "Slippage harus berada antara 0% dan 5%.", bars_tested: bars?.length || 0 };
  }
  if (!Number.isFinite(adxMin) || adxMin < 0 || adxMin > 100) {
    return { error: "Ambang ADX harus berada antara 0 dan 100.", bars_tested: bars?.length || 0 };
  }
  if (!Array.isArray(bars) || bars.length <= MIN_BARS) {
    return { error: "Data candle belum cukup. Minimal 27 candle dibutuhkan.", bars_tested: bars?.length || 0 };
  }

  const indicators = { ...addIndicators(bars), ...addTrendIndicators(bars) };
  const trades = [];
  let pending = null;
  let position = null;
  let signals = 0;

  for (let index = MIN_BARS; index < bars.length; index++) {
    const bar = bars[index];
    const low = bar.low;
    const high = bar.high;

    if (position !== null && index > position.entry_pos) {
      const levels = position.levels;
      const events = [];
      if (low <= levels.stop_loss) {
        events.push("CL");
      } else {
        if (!position.tp1_hit && high >= levels.tp1) events.push("TP1");
        const hitAfterThisBar = position.tp1_hit || events.includes("TP1");
        if (hitAfterThisBar && high >= levels.tp2) events.push("TP2");
      }

      let closed = false;
      for (const event of events) {
        const exited = position.exits.reduce((sum, item) => sum + item.fraction, 0);
        const left = 1 - exited;
        if (event === "TP1") {
          position.exits.push({ reason: "TP1", price: levels.tp1, fraction: PARTIAL_AT_TP1 });
          position.tp1_hit = true;
        } else if (event === "TP2") {
          position.exits.push({ reason: "TP2", price: levels.tp2, fraction: left });
          closed = true;
          break;
        } else if (event === "CL") {
          position.exits.push({ reason: "CL", price: levels.stop_loss, fraction: left });
          closed = true;
          break;
        }
      }

      if (closed) {
        trades.push(makeTrade(symbol, position, bar.time, feeBuy, feeSell, slippagePct));
        position = null;
      }
    }

    if (position === null && pending !== null) {
      if (index - pending.signal_pos > MAX_FILL_BARS) {
        pending = null;
      } else if (low <= pending.levels.entry_high) {
        position = {
          entry_pos: index,
          entry_time: formatWib(bar.time),
          entry_time_epoch: bar.time,
          signal_time: pending.signal_time,
          levels: pending.levels,
          tp1_hit: false,
          exits: [],
        };
        pending = null;
      }
    }

    if (position === null && pending === null && index < bars.length - 1) {
      const evaluation = evaluateAt(symbol, bars, indicators, index, { trendFilter, adxMin });
      if (evaluation && evaluation.is_buy) {
        signals += 1;
        pending = {
          signal_pos: index,
          signal_time: evaluation.bar_time,
          levels: evaluation,
        };
      }
    }
  }

  trades.sort((a, b) => a.entry_time_epoch - b.entry_time_epoch);
  let cumulativeReturn = 0;
  const equityCurve = trades.map((trade) => {
    cumulativeReturn += trade.net_pct;
    return { time: trade.exit_time_epoch, value: cumulativeReturn };
  });

  return {
    bars_tested: bars.length,
    signals_generated: signals,
    total_trades: trades.length,
    metrics: summarize(trades),
    equity_curve: equityCurve,
    trades: trades.slice(-150),
    open_position: position ? {
      entry_time: position.entry_time,
      signal_time: position.signal_time,
      entry: position.levels.entry_high,
      stop_loss: position.levels.stop_loss,
      tp1: position.levels.tp1,
      tp2: position.levels.tp2,
      tp1_hit: position.tp1_hit,
    } : null,
    pending_entry: pending ? {
      signal_time: pending.signal_time,
      entry_low: pending.levels.entry_low,
      entry_high: pending.levels.entry_high,
      bars_waited: bars.length - 1 - pending.signal_pos,
    } : null,
    settings: {
      ema_fast: EMA_FAST,
      ema_slow: EMA_SLOW,
      rsi_period: RSI_PERIOD,
      rsi_min: RSI_MIN,
      rsi_max: RSI_MAX,
      volume_lookback: VOLUME_LOOKBACK,
      volume_multiplier: VOLUME_MULTIPLIER,
      atr_period: ATR_PERIOD,
      trend_filter: trendFilter,
      trend_ema_period: EMA_TREND_PERIOD,
      trend_ema_slope_required: trendFilter !== "none",
      adx_period: ADX_PERIOD,
      adx_min: trendFilter === "ema200_adx" ? adxMin : null,
      max_fill_bars: MAX_FILL_BARS,
      tp1_partial_exit: PARTIAL_AT_TP1,
      fee_buy_pct: feeBuy * 100,
      fee_sell_pct: feeSell * 100,
      slippage_pct: slippagePct * 100,
      compounding: false,
    },
  };
}