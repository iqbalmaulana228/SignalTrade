import { db } from "hatchable";
import { fetchIndodaxCandles, TIMEFRAMES } from "lib/indodax-market.js";
import { prepareSignalIndicators, evaluateSignalAt } from "lib/backtest-engine.js";
import { prepareStructuredContext, evaluateStructuredSignalAt } from "lib/structured-strategy.js";

export const access = "admin";
export const methods = ["POST"];

const MAX_FILL_BARS = 6;
const SCALPING_MAX_FILL_BARS = 3;
const STRATEGIES = new Set(["baseline", "ema200", "ema200_adx", "scalping", "ema200_macd_structured"]);
const PARTIAL_AT_TP1 = 0.5;
const MIN_SIGNAL_BARS = 26;

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function unpack(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function strategyOptions(strategy) {
  if (strategy === "scalping") return { profile: "scalping", trendFilter: "none" };
  if (strategy === "ema200") return { trendFilter: "ema200" };
  if (strategy === "ema200_adx") return { trendFilter: "ema200_adx", adxMin: 20 };
  return { trendFilter: "none" };
}

function sell(active, fractionOfInitial, level, reason, slippagePct, candleTime) {
  const quantityToSell = Math.min(active.remaining_quantity, active.quantity * fractionOfInitial);
  if (!(quantityToSell > 0)) return 0;

  const executionPrice = level * (1 - slippagePct / 100);
  const grossProceeds = quantityToSell * executionPrice;
  const fee = grossProceeds * active.fee_sell_pct / 100;
  const netProceeds = grossProceeds - fee;

  active.remaining_quantity = Math.max(0, active.remaining_quantity - quantityToSell);
  active.gross_proceeds_idr += grossProceeds;
  active.net_proceeds_idr += netProceeds;
  active.sell_fee_idr += fee;
  active.exits.push({
    reason,
    candle: candleTime,
    price: executionPrice,
    quantity: quantityToSell,
    fee_idr: fee,
    net_proceeds_idr: netProceeds,
  });
  return netProceeds;
}

function closeRecord(active, candle) {
  const soldQuantity = active.quantity - active.remaining_quantity;
  const exitPriceAvg = soldQuantity > 0 ? active.gross_proceeds_idr / soldQuantity : 0;
  const pnl = active.net_proceeds_idr - active.cost_idr;
  return {
    pair: active.pair,
    interval: active.interval,
    strategy: active.strategy,
    signal_candle: active.signal_candle,
    entry_candle: active.entry_candle,
    exit_candle: candle.time,
    signal_time: active.signal_candle,
    entry_time: active.entry_time ?? active.entry_candle,
    exit_time: candle.time,
    entry_price: active.entry_price,
    exit_price_avg: exitPriceAvg,
    quantity: active.quantity,
    stop_loss: active.initial_stop_loss ?? active.stop_loss,
    tp1: active.tp1,
    tp2: active.tp2,
    cost_idr: active.cost_idr,
    proceeds_idr: active.net_proceeds_idr,
    buy_fee_idr: active.buy_fee_idr,
    sell_fee_idr: active.sell_fee_idr,
    total_fees_idr: active.buy_fee_idr + active.sell_fee_idr,
    pnl_idr: pnl,
    pnl_pct: active.cost_idr > 0 ? pnl / active.cost_idr * 100 : 0,
    exit_reason: active.exits.map((item) => item.reason).join(" + "),
    exits: active.exits,
  };
}

function addStructuredLeg(active, rawPrice, candleTime, tradeSize, feeBuyPct, slippagePct) {
  const notional = tradeSize / 3;
  const fillPrice = rawPrice * (1 + slippagePct / 100);
  const quantity = notional / fillPrice;
  const buyFee = notional * feeBuyPct / 100;
  const allocatedCost = notional + buyFee;
  const legs = active.legs || [];
  legs.push({ raw_price: rawPrice, fill_price: fillPrice, quantity, notional_idr: notional, buy_fee_idr: buyFee, time: candleTime });
  active.legs = legs;
  active.quantity = num(active.quantity) + quantity;
  active.remaining_quantity = num(active.remaining_quantity) + quantity;
  active.cost_idr = num(active.cost_idr) + allocatedCost;
  active.buy_fee_idr = num(active.buy_fee_idr) + buyFee;
  active.entry_price = legs.reduce((sum, leg) => sum + leg.quantity * leg.fill_price, 0) / active.quantity;
  active.entry_candle ??= candleTime;
  active.entry_time ??= candleTime;
  active.status = "open";
  active.last_fill_candle = candleTime;
  const rewardR = legs.length >= 3 ? 0.5 : 0.25;
  const riskDistance = active.entry_price - active.stop_loss;
  active.tp1 = active.entry_price + riskDistance * rewardR;
  active.tp2 = active.tp1;
  active.structured_leg_count = legs.length;
  return allocatedCost;
}

function insertClosedTrade(record) {
  return {
    sql: `INSERT INTO paper_trades (
      pair, interval, strategy, signal_candle, entry_candle, exit_candle,
      signal_time, entry_time, exit_time, entry_price, exit_price_avg,
      quantity, stop_loss, tp1, tp2, cost_idr, proceeds_idr,
      buy_fee_idr, sell_fee_idr, total_fees_idr, pnl_idr, pnl_pct,
      exit_reason, exits
    ) VALUES (
      $1,$2,$3,$4,$5,$6,to_timestamp($7),to_timestamp($8),to_timestamp($9),
      $10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb
    )`,
    params: [
      record.pair, record.interval, record.strategy,
      record.signal_candle, record.entry_candle, record.exit_candle,
      record.signal_time, record.entry_time, record.exit_time,
      record.entry_price, record.exit_price_avg, record.quantity,
      record.stop_loss, record.tp1, record.tp2, record.cost_idr,
      record.proceeds_idr, record.buy_fee_idr, record.sell_fee_idr,
      record.total_fees_idr, record.pnl_idr, record.pnl_pct,
      record.exit_reason, JSON.stringify(record.exits),
    ],
  };
}

export default async function (req, res) {
  const lock = await db.query(
    "UPDATE paper_accounts SET scan_lock_until = now() + interval '180 seconds' WHERE id = 1 AND (scan_lock_until IS NULL OR scan_lock_until < now()) RETURNING *"
  );
  const account = lock.rows[0];
  if (!account) {
    return res.status(409).json({ code: "PAPER_LOCKED", error: "Paper scan lain sedang berjalan. Tunggu hingga selesai." });
  }

  try {
    if (!account.enabled) {
      return res.status(409).json({ error: "Paper scanner sedang dijeda." });
    }

    const selectedPairs = unpack(account.selected_pairs, [account.pair]);
    const pairs = Array.isArray(selectedPairs) ? [...new Set(selectedPairs)].slice(0, 4) : [account.pair];
    const interval = String(account.interval).toLowerCase();
    const strategy = String(account.strategy).toLowerCase();
    if (!pairs.length || !TIMEFRAMES[interval] || !STRATEGIES.has(strategy)) {
      return res.status(422).json({ error: "Market, timeframe, atau strategi di paper account tidak valid." });
    }
    if (strategy === "scalping" && !["1m", "5m"].includes(interval)) {
      return res.status(422).json({ error: "Strategi Scalping hanya mendukung timeframe 1m dan 5m." });
    }
    const structuredStrategy = strategy === "ema200_macd_structured";
    if (structuredStrategy && !["5m", "15m", "30m"].includes(interval)) {
      return res.status(422).json({ error: "Structured EMA200 + MACD hanya mendukung timeframe 5m, 15m, dan 30m." });
    }

    const timeframeSeconds = TIMEFRAMES[interval].seconds;
    const usesEma200 = strategy === "ema200" || strategy === "ema200_adx";
    const warmupDays = usesEma200
      ? Math.min(90, Math.max(3, Math.ceil(205 * timeframeSeconds / 86400) + 2))
      : Math.min(90, Math.max(3, Math.ceil((structuredStrategy ? 45 : 30) * timeframeSeconds / 86400) + 1));
    const marketResults = await Promise.all(pairs.map(async (pair) => {
      try {
        const market = await fetchIndodaxCandles(pair, interval, warmupDays);
        const higherMarket = structuredStrategy ? await fetchIndodaxCandles(pair, "4h", 90) : null;
        return { pair, market, higherMarket };
      } catch (error) {
        return { pair, error: String(error?.message || error).slice(0, 220) };
      }
    }));

    const now = Math.floor(Date.now() / 1000);
    const activeTrades = unpack(account.active_trades, null) ||
      (unpack(account.active_trade, null) ? [unpack(account.active_trade, null)] : []);
    const activeByPair = new Map(activeTrades.map((trade) => [trade.pair, trade]));
    const pairStates = unpack(account.pair_states, {}) || {};
    let cashBalance = num(account.cash_balance_idr);
    let realizedPnl = num(account.realized_pnl_idr);
    const feeBuyPct = num(account.fee_buy_pct);
    const feeSellPct = num(account.fee_sell_pct);
    const slippagePct = num(account.slippage_pct);
    const tradeSize = num(account.trade_size_idr);
    const options = strategyOptions(strategy);
    const maxFillBars = strategy === "scalping" ? SCALPING_MAX_FILL_BARS : MAX_FILL_BARS;

    let signals = 0;
    let fills = 0;
    let closedTrades = 0;
    let expiredEntries = 0;
    let skippedInsufficientCash = 0;
    let processedCandles = 0;
    const initializedPairs = [];
    const marketSummary = [];
    const completedRecords = [];

    for (const result of marketResults) {
      const pair = result.pair;
      if (result.error) {
        marketSummary.push({ pair, status: "error", error: result.error });
        continue;
      }

      const closedBars = result.market.candles.filter((bar) => bar.time + timeframeSeconds <= now);
      const closedHigherBars = structuredStrategy
        ? result.higherMarket.candles.filter((bar) => bar.time + 4 * 60 * 60 <= now)
        : [];
      const state = { ...(pairStates[pair] || {}) };
      const minimumBars = structuredStrategy ? 36 : MIN_SIGNAL_BARS + 1;
      if (closedBars.length < minimumBars) {
        marketSummary.push({ pair, status: "insufficient_data", bars: closedBars.length, required: minimumBars });
        continue;
      }
      if (usesEma200 && closedBars.length < 205) {
        marketSummary.push({ pair, status: "insufficient_data", bars: closedBars.length, required: 205 });
        continue;
      }
      if (structuredStrategy && closedHigherBars.length < 201) {
        marketSummary.push({
          pair,
          status: "insufficient_htf_data",
          higher_bars: closedHigherBars.length,
          required_higher_bars: 201,
        });
        continue;
      }

      const latestBar = closedBars[closedBars.length - 1];
      const lastProcessed = state.last_processed_candle === null || state.last_processed_candle === undefined
        ? null
        : num(state.last_processed_candle);

      if (lastProcessed === null) {
        state.last_processed_candle = latestBar.time;
        pairStates[pair] = state;
        initializedPairs.push(pair);
        marketSummary.push({ pair, status: "initialized", latest_candle: latestBar.time, processed_candles: 0 });
        continue;
      }

      if (lastProcessed < closedBars[0].time - timeframeSeconds) {
        marketSummary.push({
          pair,
          status: "data_gap",
          last_processed_candle: lastProcessed,
          oldest_available_candle: closedBars[0].time,
        });
        continue;
      }

      const newBarIndexes = [];
      for (let index = 0; index < closedBars.length; index += 1) {
        if (closedBars[index].time > lastProcessed) newBarIndexes.push(index);
      }
      if (!newBarIndexes.length) {
        marketSummary.push({ pair, status: "up_to_date", latest_candle: latestBar.time, processed_candles: 0 });
        continue;
      }

      const indicators = structuredStrategy ? null : prepareSignalIndicators(closedBars);
      const structuredContext = structuredStrategy
        ? prepareStructuredContext(closedBars, closedHigherBars)
        : null;
      let activeTrade = activeByPair.get(pair) || null;
      for (const index of newBarIndexes) {
        const candle = closedBars[index];
        let completedRecord = null;

        if (structuredStrategy) {
          if (activeTrade?.status === "open" && candle.time > activeTrade.entry_candle) {
            if (candle.low <= activeTrade.stop_loss) {
              cashBalance += sell(activeTrade, 1, activeTrade.stop_loss, "SL", slippagePct, candle.time);
              completedRecord = closeRecord(activeTrade, candle);
              activeTrade = null;
            } else if (candle.high >= activeTrade.tp1) {
              const reason = "STRUCTURED_TP_" + String(activeTrade.structured_leg_count || 1);
              cashBalance += sell(activeTrade, 1, activeTrade.tp1, reason, slippagePct, candle.time);
              completedRecord = closeRecord(activeTrade, candle);
              activeTrade = null;
            }
          }

          if (activeTrade?.status === "pending") {
            const waitedBars = Math.floor((candle.time - activeTrade.signal_candle) / timeframeSeconds);
            if (waitedBars > 6) {
              activeTrade = null;
              expiredEntries += 1;
            } else if (candle.low <= activeTrade.entry_limit) {
              const trancheCost = (tradeSize / 3) * (1 + feeBuyPct / 100);
              if (candle.low <= activeTrade.stop_loss) {
                activeTrade = null;
                expiredEntries += 1;
              } else if (cashBalance + 0.0000001 < trancheCost) {
                activeTrade = null;
                skippedInsufficientCash += 1;
              } else {
                cashBalance -= addStructuredLeg(activeTrade, activeTrade.entry_limit, candle.time, tradeSize, feeBuyPct, slippagePct);
                fills += 1;
              }
            }
          }

          if (activeTrade?.status === "open" && activeTrade.pending_leg) {
            const pendingLeg = activeTrade.pending_leg;
            const waitedBars = Math.floor((candle.time - pendingLeg.signal_candle) / timeframeSeconds);
            const lastLeg = activeTrade.legs[activeTrade.legs.length - 1];
            if (waitedBars > 3) {
              activeTrade.pending_leg = null;
              expiredEntries += 1;
            } else if (candle.low <= pendingLeg.entry_limit) {
              const trancheCost = (tradeSize / 3) * (1 + feeBuyPct / 100);
              if (candle.low <= activeTrade.stop_loss ||
                  !lastLeg || pendingLeg.entry_limit >= lastLeg.raw_price) {
                activeTrade.pending_leg = null;
              } else if (cashBalance + 0.0000001 < trancheCost) {
                activeTrade.pending_leg = null;
                skippedInsufficientCash += 1;
              } else {
                cashBalance -= addStructuredLeg(activeTrade, pendingLeg.entry_limit, candle.time, tradeSize, feeBuyPct, slippagePct);
                activeTrade.pending_leg = null;
                fills += 1;
              }
            }
          }

          const canEvaluate = !activeTrade ||
            (activeTrade.status === "open" && !activeTrade.pending_leg && (activeTrade.legs || []).length < 3);
          if (canEvaluate && index >= 35 && !completedRecord) {
            const evaluation = evaluateStructuredSignalAt(
              pair,
              closedBars,
              structuredContext,
              index,
              timeframeSeconds,
              { feeBuyPct, feeSellPct, slippagePct }
            );
            if (evaluation?.is_buy) {
              const lastLeg = activeTrade?.legs?.[activeTrade.legs.length - 1];
              if (!activeTrade || (lastLeg && evaluation.price < lastLeg.raw_price)) {
                signals += 1;
                if (!activeTrade) {
                  activeTrade = {
                    status: "pending",
                    pair,
                    interval,
                    strategy,
                    signal_candle: candle.time,
                    signal_time: candle.time,
                    entry_limit: evaluation.price,
                    stop_loss: evaluation.stop_loss,
                    initial_stop_loss: evaluation.stop_loss,
                    tp1: evaluation.tp1,
                    tp2: evaluation.tp2,
                    fee_sell_pct: feeSellPct,
                    legs: [],
                    quantity: 0,
                    remaining_quantity: 0,
                    cost_idr: 0,
                    buy_fee_idr: 0,
                    gross_proceeds_idr: 0,
                    net_proceeds_idr: 0,
                    sell_fee_idr: 0,
                    exits: [],
                  };
                } else {
                  activeTrade.pending_leg = {
                    signal_candle: candle.time,
                    entry_limit: evaluation.price,
                  };
                }
              }
            }
          }
        } else {
          if (activeTrade && activeTrade.status === "open" && strategy !== "scalping" && candle.time > activeTrade.entry_candle) {
            if (candle.low <= activeTrade.stop_loss) {
              cashBalance += sell(activeTrade, 1, activeTrade.stop_loss, "SL", slippagePct, candle.time);
              completedRecord = closeRecord(activeTrade, candle);
              activeTrade = null;
            } else {
              if (!activeTrade.tp1_hit && candle.high >= activeTrade.tp1) {
                cashBalance += sell(activeTrade, PARTIAL_AT_TP1, activeTrade.tp1, "TP1", slippagePct, candle.time);
                activeTrade.tp1_hit = true;
                const remainingCost = activeTrade.cost_idr * (activeTrade.remaining_quantity / activeTrade.quantity);
                const netSellFactor = (1 - slippagePct / 100) * (1 - feeSellPct / 100);
                if (activeTrade.remaining_quantity > 0 && netSellFactor > 0) {
                  activeTrade.break_even_stop_loss = remainingCost /
                    (activeTrade.remaining_quantity * netSellFactor);
                  activeTrade.stop_loss = activeTrade.break_even_stop_loss;
                }
              }
              if (activeTrade && activeTrade.tp1_hit && candle.high >= activeTrade.tp2) {
                cashBalance += sell(activeTrade, 1, activeTrade.tp2, "TP2", slippagePct, candle.time);
                completedRecord = closeRecord(activeTrade, candle);
                activeTrade = null;
              }
            }
          }

          if (activeTrade && activeTrade.status === "pending") {
            const waitedBars = Math.floor((candle.time - activeTrade.signal_candle) / timeframeSeconds);
            if (waitedBars > maxFillBars) {
              activeTrade = null;
              expiredEntries += 1;
            } else if (strategy !== "scalping" && candle.low <= activeTrade.entry_limit) {
              const fillPrice = activeTrade.entry_limit * (1 + slippagePct / 100);
              const quantity = tradeSize / fillPrice;
              const buyFee = tradeSize * feeBuyPct / 100;
              const cost = tradeSize + buyFee;
              if (cashBalance + 0.0000001 < cost) {
                activeTrade = null;
                skippedInsufficientCash += 1;
              } else {
                cashBalance -= cost;
                fills += 1;
                activeTrade = {
                  ...activeTrade,
                  status: "open",
                  entry_candle: candle.time,
                  entry_time: candle.time,
                  entry_price: fillPrice,
                  quantity,
                  remaining_quantity: quantity,
                  cost_idr: cost,
                  buy_fee_idr: buyFee,
                  fee_sell_pct: feeSellPct,
                  gross_proceeds_idr: 0,
                  net_proceeds_idr: 0,
                  sell_fee_idr: 0,
                  tp1_hit: false,
                  exits: [],
                };
              }
            }
          }

          if (!activeTrade && strategy !== "scalping" && index >= MIN_SIGNAL_BARS) {
            const evaluation = evaluateSignalAt(pair, closedBars, indicators, index, options);
            if (evaluation && evaluation.is_buy) {
              signals += 1;
              activeTrade = {
                status: "pending",
                pair,
                interval,
                strategy,
                signal_candle: candle.time,
                entry_limit: evaluation.entry_high,
                stop_loss: evaluation.stop_loss,
                tp1: evaluation.tp1,
                tp2: evaluation.tp2,
                fee_sell_pct: feeSellPct,
              };
            }
          }
        }

        if (completedRecord) {
          realizedPnl += completedRecord.pnl_idr;
          completedRecords.push(completedRecord);
          closedTrades += 1;
        }
      }

      if (activeTrade) activeByPair.set(pair, activeTrade);
      else activeByPair.delete(pair);
      state.last_processed_candle = latestBar.time;
      pairStates[pair] = state;
      processedCandles += newBarIndexes.length;
      marketSummary.push({
        pair,
        status: "processed",
        latest_candle: latestBar.time,
        processed_candles: newBarIndexes.length,
        active_status: activeTrade?.status || "none",
      });
    }

    const nextActiveTrades = [...activeByPair.values()]
      .filter((trade) => pairs.includes(trade.pair))
      .sort((a, b) => pairs.indexOf(a.pair) - pairs.indexOf(b.pair));
    const primaryState = pairStates[pairs[0]] || {};
    const legacyActive = nextActiveTrades.find((trade) => trade.pair === pairs[0]) || null;
    const errors = marketSummary.filter((item) => ["error", "data_gap", "insufficient_data", "insufficient_htf_data"].includes(item.status));
    const statements = [{
      sql: "UPDATE paper_accounts SET cash_balance_idr = $1, realized_pnl_idr = $2, active_trades = $3::jsonb, active_trade = $4::jsonb, pair_states = $5::jsonb, last_processed_candle = $6, last_scan_at = now(), last_error = $7, updated_at = now() WHERE id = 1",
      params: [
        cashBalance,
        realizedPnl,
        JSON.stringify(nextActiveTrades),
        legacyActive ? JSON.stringify(legacyActive) : null,
        JSON.stringify(pairStates),
        primaryState.last_processed_candle ?? null,
        errors.length ? errors.map((item) => item.pair + ": " + (item.error || item.status)).join(" | ").slice(0, 500) : null,
      ],
    }];
    for (const record of completedRecords) statements.push(insertClosedTrade(record));
    await db.transaction(statements);

    return res.json({
      ok: true,
      initialized: initializedPairs.length === pairs.length && processedCandles === 0,
      initialized_pairs: initializedPairs,
      processed_candles: processedCandles,
      signals_generated: signals,
      entry_fills: fills,
      closed_trades: closedTrades,
      expired_entries: expiredEntries,
      skipped_insufficient_cash: skippedInsufficientCash,
      cash_balance_idr: cashBalance,
      realized_pnl_idr: realizedPnl,
      active_trades: nextActiveTrades,
      markets: marketSummary,
      message: "Paper scan multi-market selesai.",
    });
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    try {
      await db.query("UPDATE paper_accounts SET last_error = $1, updated_at = now() WHERE id = 1", [message]);
    } catch (writeError) {
      console.error("Paper scan error state could not be saved", String(writeError?.message || writeError));
    }
    console.error("Paper scan failed", message);
    return res.status(502).json({ error: message || "Paper scan gagal." });
  } finally {
    try {
      await db.query("UPDATE paper_accounts SET scan_lock_until = NULL WHERE id = 1");
    } catch (unlockError) {
      console.error("Paper scan lock release failed", String(unlockError?.message || unlockError));
    }
  }
}