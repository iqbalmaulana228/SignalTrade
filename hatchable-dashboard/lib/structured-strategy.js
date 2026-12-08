const HTF_SECONDS = 4 * 60 * 60;
const HTF_EMA_PERIOD = 200;
const MACD_FAST = 12;
const MACD_SLOW = 26;
const MACD_SIGNAL = 9;
const ATR_PERIOD = 14;
const ENTRY_LEGS = 3;
const FIRST_TWO_TARGET_R = 0.25;
const THIRD_TARGET_R = 0.5;

function ema(values, period) {
  const result = new Array(values.length).fill(null);
  if (values.length < period) return result;
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  let value = seed / period;
  result[period - 1] = value;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    value = values[i] * alpha + value * (1 - alpha);
    result[i] = value;
  }
  return result;
}

function atrSeries(bars) {
  const result = new Array(bars.length).fill(null);
  if (bars.length <= ATR_PERIOD) return result;
  const ranges = [];
  for (let i = 1; i < bars.length; i += 1) {
    const bar = bars[i];
    const previous = bars[i - 1];
    ranges.push(Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previous.close),
      Math.abs(bar.low - previous.close)
    ));
  }
  if (ranges.length < ATR_PERIOD) return result;
  let value = ranges.slice(0, ATR_PERIOD).reduce((sum, item) => sum + item, 0) / ATR_PERIOD;
  result[ATR_PERIOD] = value;
  for (let i = ATR_PERIOD + 1; i < bars.length; i += 1) {
    value = (value * (ATR_PERIOD - 1) + ranges[i - 1]) / ATR_PERIOD;
    result[i] = value;
  }
  return result;
}

function macdSeries(bars) {
  const closes = bars.map((bar) => Number(bar.close));
  const fast = ema(closes, MACD_FAST);
  const slow = ema(closes, MACD_SLOW);
  const line = closes.map((_, i) =>
    Number.isFinite(fast[i]) && Number.isFinite(slow[i]) ? fast[i] - slow[i] : null
  );
  const first = line.findIndex((value) => Number.isFinite(value));
  const signal = new Array(line.length).fill(null);
  if (first < 0) return { line, signal };
  let value = line[first];
  signal[first] = value;
  const alpha = 2 / (MACD_SIGNAL + 1);
  for (let i = first + 1; i < line.length; i += 1) {
    if (!Number.isFinite(line[i])) continue;
    value = line[i] * alpha + value * (1 - alpha);
    signal[i] = value;
  }
  return { line, signal };
}

function wib(epochSeconds) {
  const value = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSeconds * 1000));
  return value.replace(" ", "T") + "+07:00";
}

function latestClosedHigherIndex(higherBars, executionCloseTime) {
  let low = 0;
  let high = higherBars.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (higherBars[mid].time + HTF_SECONDS <= executionCloseTime) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

export function prepareStructuredContext(executionBars, higherBars) {
  if (!Array.isArray(executionBars) || !Array.isArray(higherBars)) {
    throw new Error("Candle execution dan 4H harus berupa array.");
  }
  const macd = macdSeries(executionBars);
  const higherEma = ema(higherBars.map((bar) => Number(bar.close)), HTF_EMA_PERIOD);
  return {
    macdLine: macd.line,
    macdSignal: macd.signal,
    atr: atrSeries(executionBars),
    higherBars,
    higherEma,
  };
}

export function evaluateStructuredSignalAt(symbol, bars, context, index, intervalSeconds, costs = {}) {
  if (!Array.isArray(bars) || index < 35 || index >= bars.length) return null;
  const bar = bars[index];
  const previousLine = context.macdLine[index - 1];
  const previousSignal = context.macdSignal[index - 1];
  const currentLine = context.macdLine[index];
  const currentSignal = context.macdSignal[index];
  const atr = context.atr[index];

  if (![previousLine, previousSignal, currentLine, currentSignal, atr].every(Number.isFinite)) return null;

  const higherIndex = latestClosedHigherIndex(context.higherBars, bar.time + intervalSeconds);
  if (higherIndex < HTF_EMA_PERIOD - 1) return null;
  const higherBar = context.higherBars[higherIndex];
  const higherEma = context.higherEma[higherIndex];
  const previousHigherEma = context.higherEma[higherIndex - 1];
  if (![higherEma, previousHigherEma, higherBar.close].every(Number.isFinite)) return null;

  const trendUp = higherBar.close > higherEma;
  const priceAboveTrend = bar.close > higherEma;
  const macdBullishCross = previousLine <= previousSignal && currentLine > currentSignal;
  const crossedBelowZero = currentLine < 0;
  const stopLoss = higherEma - atr * 0.15;
  const risk = bar.close - stopLoss;
  const riskOk = risk > 0;

  const targetR = FIRST_TWO_TARGET_R;
  const target = bar.close + risk * targetR;
  const feeBuy = Number.isFinite(costs.feeBuyPct) ? costs.feeBuyPct : 0;
  const feeSell = Number.isFinite(costs.feeSellPct) ? costs.feeSellPct : 0;
  const slippage = Number.isFinite(costs.slippagePct) ? costs.slippagePct : 0;
  const simulatedEntry = bar.close * (1 + slippage / 100);
  const simulatedExit = target * (1 - slippage / 100);
  const netTargetPct = (
    simulatedExit * (1 - feeSell / 100) /
    (simulatedEntry * (1 + feeBuy / 100)) - 1
  ) * 100;
  const costPass = netTargetPct > 0.03;

  return {
    symbol,
    bar_time_epoch: bar.time,
    bar_time: wib(bar.time),
    price: bar.close,
    macd: currentLine,
    macd_signal: currentSignal,
    htf_ema200: higherEma,
    htf_close: higherBar.close,
    atr,
    stop_loss: stopLoss,
    tp1: target,
    tp2: bar.close + risk * THIRD_TARGET_R,
    risk_distance: risk,
    risk_ok: riskOk,
    net_target_pct: netTargetPct,
    trend_ok: trendUp,
    price_above_trend: priceAboveTrend,
    macd_bullish_cross: macdBullishCross,
    macd_below_zero: crossedBelowZero,
    cost_ok: costPass,
    is_buy: riskOk && trendUp && priceAboveTrend && macdBullishCross && crossedBelowZero && costPass,
  };
}

function averageEntry(legs) {
  const quantity = legs.reduce((sum, leg) => sum + leg.quantity, 0);
  const weighted = legs.reduce((sum, leg) => sum + leg.quantity * leg.fill_price, 0);
  return quantity > 0 ? weighted / quantity : 0;
}

function updatePositionTarget(position) {
  const average = averageEntry(position.legs);
  const rewardR = position.legs.length >= ENTRY_LEGS ? THIRD_TARGET_R : FIRST_TWO_TARGET_R;
  position.average_entry = average;
  position.target_r = rewardR;
  position.target_price = average + (average - position.stop_loss) * rewardR;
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
  const grossWins = wins.reduce((sum, trade) => sum + trade.net_pct, 0);
  const grossLosses = -losses.reduce((sum, trade) => sum + trade.net_pct, 0);
  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of trades) {
    equity += trade.net_pct;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return {
    trades: trades.length,
    win_rate: wins.length / trades.length * 100,
    avg_r: trades.reduce((sum, trade) => sum + trade.gross_r, 0) / trades.length,
    avg_net_pct: trades.reduce((sum, trade) => sum + trade.net_pct, 0) / trades.length,
    total_net_pct: equity,
    profit_factor: grossLosses > 0 ? grossWins / grossLosses : null,
    max_drawdown_pct: drawdown,
  };
}

function closeStructuredTrade(position, exitTime, exitReason, rawExit, feeBuy, feeSell, slippagePct) {
  const totalQuantity = position.legs.reduce((sum, leg) => sum + leg.quantity, 0);
  const grossEntryValue = position.legs.reduce((sum, leg) => sum + leg.quantity * leg.fill_price, 0);
  const buyFees = grossEntryValue * feeBuy;
  const entryCost = grossEntryValue + buyFees;
  const executionExit = rawExit * (1 - slippagePct);
  const grossProceeds = totalQuantity * executionExit;
  const sellFees = grossProceeds * feeSell;
  const netProceeds = grossProceeds - sellFees;
  const riskValue = position.legs.reduce(
    (sum, leg) => sum + leg.quantity * Math.max(0, leg.fill_price - position.stop_loss),
    0
  );
  const grossPnl = totalQuantity * (rawExit - position.average_entry);
  const netPct = entryCost > 0 ? (netProceeds / entryCost - 1) * 100 : 0;
  return {
    symbol: position.symbol,
    signal_time: position.signal_time,
    entry_time: position.entry_time,
    entry_time_epoch: position.entry_time_epoch,
    exit_time: wib(exitTime),
    exit_time_epoch: exitTime,
    fill: position.average_entry,
    average_entry: position.average_entry,
    legs: position.legs.length,
    leg_entries: position.legs.map((leg) => ({
      price: leg.fill_price,
      time: wib(leg.time),
      quantity: leg.quantity,
    })),
    stop_loss: position.stop_loss,
    tp1: position.target_price,
    tp2: position.target_price,
    exits: [{ reason: exitReason, price: executionExit, fraction: 1 }],
    outcome: exitReason,
    gross_r: riskValue > 0 ? grossPnl / riskValue : 0,
    net_pct: netPct,
    buy_fees: buyFees,
    sell_fees: sellFees,
    total_fees: buyFees + sellFees,
  };
}

export function runStructuredBacktest(symbol, bars, higherBars, feeBuy = 0, feeSell = 0, slippagePct = 0, intervalSeconds = 1800) {
  if (!Array.isArray(bars) || bars.length < 45) {
    return { error: "Data execution belum cukup. Minimal 45 candle diperlukan.", bars_tested: bars?.length || 0 };
  }
  if (!Array.isArray(higherBars) || higherBars.length < HTF_EMA_PERIOD + 1) {
    return {
      error: "Data 4H belum cukup untuk warm-up EMA 200. Dibutuhkan minimal 201 candle 4H.",
      bars_tested: bars.length,
      higher_bars_tested: higherBars?.length || 0,
    };
  }
  if (![feeBuy, feeSell, slippagePct].every(Number.isFinite) ||
      feeBuy < 0 || feeSell < 0 || slippagePct < 0 ||
      feeBuy > 0.05 || feeSell > 0.05 || slippagePct > 0.05) {
    return { error: "Asumsi fee atau slippage tidak valid.", bars_tested: bars.length };
  }

  const context = prepareStructuredContext(bars, higherBars);
  const trades = [];
  let position = null;
  let pending = null;
  let signals = 0;
  let expired = 0;
  const diagnostics = {
    execution_bars: bars.length,
    higher_bars: higherBars.length,
    macd_atr_ready_bars: 0,
    closed_4h_ema_ready_bars: 0,
    valid_evaluations: 0,
    trend_aligned_bars: 0,
    macd_bullish_crosses: 0,
    macd_below_zero_bars: 0,
    trend_and_macd_setups: 0,
    cost_qualified_setups: 0,
    rejected_by_cost_model: 0,
    trend_filter_rejections: 0,
  };

  for (let index = 35; index < bars.length; index += 1) {
    const bar = bars[index];
    let openedThisBar = false;

    if (position && index > position.last_fill_index) {
      let exitReason = null;
      let exitPrice = null;
      if (bar.low <= position.stop_loss) {
        exitReason = "SL";
        exitPrice = position.stop_loss;
      } else if (bar.high >= position.target_price) {
        exitReason = "TP";
        exitPrice = position.target_price;
      }
      if (exitReason) {
        trades.push(closeStructuredTrade(
          position, bar.time, exitReason, exitPrice, feeBuy, feeSell, slippagePct
        ));
        position = null;
        pending = null;
        continue;
      }
    }

    if (pending) {
      const waited = index - pending.signal_index;
      const maxWait = pending.kind === "add" ? 3 : 6;
      if (waited > maxWait) {
        pending = null;
        expired += 1;
      } else if (bar.low <= pending.entry_limit) {
        const rawFill = pending.entry_limit;
        const lastLeg = position?.legs[position.legs.length - 1];
        if (bar.low <= pending.stop_loss) {
          pending = null;
          expired += 1;
        } else if (pending.kind === "add" && (!lastLeg || rawFill >= lastLeg.raw_price)) {
          pending = null;
        } else if (rawFill > pending.stop_loss) {
          const fillPrice = rawFill * (1 + slippagePct);
          const notional = 1 / ENTRY_LEGS;
          const quantity = notional / fillPrice;
          if (!position) {
            position = {
              symbol,
              signal_time: pending.signal_time,
              entry_time: wib(bar.time),
              entry_time_epoch: bar.time,
              stop_loss: pending.stop_loss,
              legs: [],
              last_fill_index: index,
            };
          }
          position.legs.push({
            raw_price: rawFill,
            fill_price: fillPrice,
            quantity,
            time: bar.time,
          });
          position.last_fill_index = index;
          updatePositionTarget(position);
          pending = null;
          openedThisBar = true;
        }
      }
    }

    const higherIndex = latestClosedHigherIndex(context.higherBars, bar.time + intervalSeconds);
    if (
      Number.isFinite(context.macdLine[index - 1]) &&
      Number.isFinite(context.macdSignal[index - 1]) &&
      Number.isFinite(context.macdLine[index]) &&
      Number.isFinite(context.macdSignal[index]) &&
      Number.isFinite(context.atr[index])
    ) diagnostics.macd_atr_ready_bars += 1;
    if (higherIndex >= HTF_EMA_PERIOD - 1) {
      diagnostics.closed_4h_ema_ready_bars += 1;

    }
    const evaluation = evaluateStructuredSignalAt(
      symbol, bars, context, index, intervalSeconds,
      { feeBuyPct: feeBuy * 100, feeSellPct: feeSell * 100, slippagePct: slippagePct * 100 }
    );
    if (evaluation) {
      diagnostics.valid_evaluations += 1;
      if (evaluation.trend_ok && evaluation.price_above_trend) diagnostics.trend_aligned_bars += 1;
      else diagnostics.trend_filter_rejections += 1;
      if (evaluation.macd_bullish_cross) diagnostics.macd_bullish_crosses += 1;
      if (evaluation.macd_below_zero) diagnostics.macd_below_zero_bars += 1;
      if (evaluation.trend_ok && evaluation.price_above_trend &&
          evaluation.macd_bullish_cross && evaluation.macd_below_zero) {
        diagnostics.trend_and_macd_setups += 1;
        if (evaluation.cost_ok) diagnostics.cost_qualified_setups += 1;
        else diagnostics.rejected_by_cost_model += 1;
      }
    }

    if (!pending && !openedThisBar && evaluation?.is_buy) {
      if (!position) {
        signals += 1;
        pending = {
          kind: "initial",
          signal_index: index,
          signal_time: evaluation.bar_time,
          entry_limit: evaluation.price,
          stop_loss: evaluation.stop_loss,
        };
      } else if (
        position.legs.length < ENTRY_LEGS &&
        evaluation.price < position.legs[position.legs.length - 1].raw_price
      ) {
        signals += 1;
        pending = {
          kind: "add",
          signal_index: index,
          signal_time: evaluation.bar_time,
          entry_limit: evaluation.price,
          stop_loss: position.stop_loss,
        };
      }
    }
  }

  trades.sort((a, b) => a.entry_time_epoch - b.entry_time_epoch);
  let cumulative = 0;
  const equityCurve = trades.map((trade) => {
    cumulative += trade.net_pct;
    return { time: trade.exit_time_epoch, value: cumulative };
  });
  return {
    bars_tested: bars.length,
    higher_bars_tested: higherBars.length,
    signals_generated: signals,
    signal_diagnostics: diagnostics,
    expired_entries: expired,
    total_trades: trades.length,
    metrics: summarize(trades),
    equity_curve: equityCurve,
    trades: trades.slice(-150),
    open_position: position ? {
      entry_time: position.entry_time,
      entry: position.average_entry,
      legs: position.legs.length,
      stop_loss: position.stop_loss,
      target: position.target_price,
      target_r: position.target_r,
    } : null,
    pending_entry: pending ? {
      signal_time: pending.signal_time,
      entry: pending.entry_limit,
      leg: pending.kind,
      bars_waited: bars.length - 1 - pending.signal_index,
    } : null,
    settings: {
      strategy: "structured_ema200_macd",
      higher_timeframe: "4h",
      higher_ema_period: HTF_EMA_PERIOD,
      macd: "12/26/9",
      macd_zero_line_filter: "bullish cross below zero",
      max_entries: ENTRY_LEGS,
      entry_sizing: "equal notional; total 100% split into three legs",
      first_two_target_r: FIRST_TWO_TARGET_R,
      third_target_r: THIRD_TARGET_R,
      stop: "0.15 x ATR(14) below 4H EMA200",
      entry_expiry_bars: 6,
      add_entry_expiry_bars: 3,
      fee_buy_pct: feeBuy * 100,
      fee_sell_pct: feeSell * 100,
      slippage_pct: slippagePct * 100,
      compounding: false,
    },
  };
}
