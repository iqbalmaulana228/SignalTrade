import { db } from "hatchable";
import { fetchIndodaxPairs } from "lib/indodax-market.js";

export const access = "admin";
export const methods = ["POST"];

const SCALPING_MAX_HOLD_SECONDS = 5 * 60;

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

function sell(active, fractionOfInitial, rawPrice, reason, slippagePct, tickTime) {
  const quantityToSell = Math.min(active.remaining_quantity, active.quantity * fractionOfInitial);
  if (!(quantityToSell > 0)) return 0;

  const executionPrice = rawPrice * (1 - slippagePct / 100);
  const grossProceeds = quantityToSell * executionPrice;
  const fee = grossProceeds * active.fee_sell_pct / 100;
  const netProceeds = grossProceeds - fee;
  const allocatedCost = active.cost_idr * (quantityToSell / active.quantity);
  const exitPnl = netProceeds - allocatedCost;

  active.remaining_quantity = Math.max(0, active.remaining_quantity - quantityToSell);
  active.gross_proceeds_idr += grossProceeds;
  active.net_proceeds_idr += netProceeds;
  active.sell_fee_idr += fee;
  active.realized_partial_pnl_idr = num(active.realized_partial_pnl_idr) + exitPnl;
  active.exits.push({
    reason,
    candle: tickTime,
    price: executionPrice,
    quantity: quantityToSell,
    fee_idr: fee,
    net_proceeds_idr: netProceeds,
    pnl_idr: exitPnl,
    execution: "indodax_trade_tick",
  });
  return netProceeds;
}

function closeRecord(active, tickTime, timeframeSeconds) {
  const soldQuantity = active.quantity - active.remaining_quantity;
  const exitPriceAvg = soldQuantity > 0 ? active.gross_proceeds_idr / soldQuantity : 0;
  const pnl = active.net_proceeds_idr - active.cost_idr;
  const exitCandle = Math.floor(tickTime / timeframeSeconds) * timeframeSeconds;

  return {
    pair: active.pair,
    interval: active.interval,
    strategy: active.strategy,
    signal_candle: active.signal_candle,
    entry_candle: active.entry_candle,
    exit_candle: exitCandle,
    signal_time: active.signal_time ?? active.signal_candle,
    entry_time: active.entry_time ?? active.entry_candle,
    exit_time: tickTime,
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

function validEntrySignal(body, price) {
  const context = body.signal_context && typeof body.signal_context === "object" ? body.signal_context : {};
  const momentumPct = num(context.momentum_pct, NaN);
  const buyVolumeShare = num(context.buy_volume_share, NaN);
  const emaFast = num(context.ema_fast, NaN);
  const emaSlow = num(context.ema_slow, NaN);
  const rsi = num(context.rsi, NaN);
  const atr = num(context.atr, NaN);

  const valid = body.entry_signal === true &&
    String(body.side || "").toLowerCase() === "buy" &&
    Number.isFinite(momentumPct) && momentumPct >= 0.025 && momentumPct <= 2.5 &&
    Number.isFinite(buyVolumeShare) && buyVolumeShare >= 0.55 && buyVolumeShare <= 1 &&
    Number.isFinite(emaFast) && Number.isFinite(emaSlow) &&
    emaFast > emaSlow && price > emaFast &&
    Number.isFinite(rsi) && rsi >= 48 && rsi <= 72 &&
    Number.isFinite(atr) && atr > 0 && atr < price * 0.03;

  return valid ? { momentumPct, buyVolumeShare, emaFast, emaSlow, rsi, atr } : null;
}

export default async function (req, res) {
  const body = req.body || {};
  const pair = String(body.pair || "").trim().toUpperCase();
  const price = Number(body.price);
  const timestamp = Math.floor(Number(body.timestamp));
  const sequence = Math.floor(Number(body.sequence));
  const now = Math.floor(Date.now() / 1000);

  if (!/^[A-Z0-9]+IDR$/.test(pair)) {
    return res.status(400).json({ error: "Pair tick tidak valid." });
  }
  if (!Number.isFinite(price) || price <= 0) {
    return res.status(400).json({ error: "Harga tick tidak valid." });
  }
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > now + 15) {
    return res.status(400).json({ error: "Timestamp tick tidak valid." });
  }
  if (!Number.isSafeInteger(sequence) || sequence <= 0) {
    return res.status(400).json({ error: "Sequence tick tidak valid." });
  }
  if (now - timestamp > 15) {
    return res.status(409).json({ code: "STALE_TICK", error: "Tick terlalu lama; sinyal entry/exit dilewati." });
  }

  const lock = await db.query(
    "UPDATE paper_accounts SET scan_lock_until = now() + interval '20 seconds' WHERE id = 1 AND (scan_lock_until IS NULL OR scan_lock_until < now()) RETURNING *"
  );
  const account = lock.rows[0];
  if (!account) {
    return res.status(409).json({
      code: "PAPER_LOCKED",
      error: "Paper engine sedang menyimpan candle atau transaksi lain. Tick akan dicoba kembali.",
    });
  }

  try {
    if (!account.enabled) {
      return res.status(409).json({ code: "PAPER_PAUSED", error: "Paper Trading sedang dijeda." });
    }
    if (account.strategy !== "scalping") {
      return res.status(409).json({ code: "STRATEGY_MISMATCH", error: "Tick execution hanya aktif pada strategi Scalping." });
    }

    const marketList = await fetchIndodaxPairs();
    if (!marketList.some((item) => item.symbol === pair)) {
      return res.status(400).json({ error: "Market tidak aktif atau tidak tersedia di Indodax." });
    }
    const selectedPairs = unpack(account.selected_pairs, [account.pair]);
    if (!Array.isArray(selectedPairs) || !selectedPairs.includes(pair)) {
      return res.status(409).json({ code: "PAIR_MISMATCH", error: "Pair tick tidak termasuk empat market Paper Trading yang dipilih." });
    }

    const pairStates = unpack(account.pair_states, {}) || {};
    const pairState = pairStates[pair] || {};
    const lastSequence = num(pairState.last_tick_sequence, 0);
    if (sequence <= lastSequence) {
      return res.json({ ok: true, action: "duplicate", pair, message: "Tick duplikat diabaikan." });
    }

    const interval = String(account.interval).toLowerCase();
    const timeframeSeconds = interval === "1m" ? 60 : interval === "5m" ? 300 : 0;
    if (!timeframeSeconds) {
      return res.status(422).json({ error: "Timeframe Scalping tidak valid." });
    }

    const activeTrades = unpack(account.active_trades, null) ||
      (unpack(account.active_trade, null) ? [unpack(account.active_trade, null)] : []);
    let active = activeTrades.find((item) => item.pair === pair) || null;
    let cash = num(account.cash_balance_idr);
    let realized = num(account.realized_pnl_idr);
    const tradeSize = num(account.trade_size_idr);
    const feeBuyPct = num(account.fee_buy_pct);
    const feeSellPct = num(account.fee_sell_pct);
    const slippagePct = num(account.slippage_pct);
    let action = "none";
    let message = "Belum ada level eksekusi yang tersentuh.";
    let completedRecord = null;

    if (!active) {
      const signal = validEntrySignal(body, price);
      if (!signal) {
        return res.json({
          ok: true,
          pair,
          action: body.entry_signal === true ? "signal_rejected" : "none",
          message: body.entry_signal === true
            ? "Sinyal tick tidak lolos validasi momentum atau tren."
            : "Menunggu sinyal momentum real-time.",
        });
      }

      const lastActionAt = num(pairState.last_action_at, 0);
      if (lastActionAt > 0 && timestamp - lastActionAt < 20) {
        return res.json({ ok: true, action: "cooldown", pair, message: "Entry ditahan oleh jeda 20 detik untuk market ini." });
      }

      if (activeTrades.length >= 4) {
        return res.json({ ok: true, action: "position_limit", pair, message: "Batas empat posisi aktif sudah tercapai." });
      }

      const minRiskPct = feeBuyPct + feeSellPct + (2 * slippagePct) + 0.15;
      const riskDistance = Math.max(signal.atr * 0.8, price * minRiskPct / 100);
      const fillPrice = price * (1 + slippagePct / 100);
      const quantity = tradeSize / fillPrice;
      const buyFee = tradeSize * feeBuyPct / 100;
      const cost = tradeSize + buyFee;

      if (cash + 0.0000001 < cost) {
        return res.json({
          ok: true,
          action: "entry_rejected",
          pair,
          message: "Entry dibatalkan karena saldo virtual bersama tidak cukup untuk modal dan fee.",
        });
      }

      const entryCandle = Math.floor(timestamp / timeframeSeconds) * timeframeSeconds;
      const stopLoss = fillPrice - riskDistance;
      const tp1 = fillPrice + (riskDistance * 1.25);
      const tp2 = fillPrice + (riskDistance * 2);

      cash -= cost;
      active = {
        status: "open",
        pair,
        interval,
        strategy: "scalping",
        signal_candle: entryCandle,
        signal_time: timestamp,
        entry_candle: entryCandle,
        entry_time: timestamp,
        entry_price: fillPrice,
        entry_sequence: sequence,
        entry_reason: "Tick momentum breakout",
        signal_context: signal,
        quantity,
        remaining_quantity: quantity,
        cost_idr: cost,
        buy_fee_idr: buyFee,
        fee_sell_pct: feeSellPct,
        gross_proceeds_idr: 0,
        net_proceeds_idr: 0,
        sell_fee_idr: 0,
        realized_partial_pnl_idr: 0,
        tp1_hit: false,
        exits: [],
        stop_loss: stopLoss,
        initial_stop_loss: stopLoss,
        tp1,
        tp2,
        risk_distance: riskDistance,
      };
      action = "entry_filled";
      message = "BUY " + pair + " terisi pada tick momentum real-time.";
    } else if (active.status === "pending") {
      const waitedBars = Math.floor((timestamp - num(active.signal_candle)) / timeframeSeconds);
      if (waitedBars > 3) {
        active = null;
        action = "entry_expired";
        message = "Pending entry " + pair + " kedaluwarsa.";
      } else if (price <= num(active.entry_limit)) {
        const fillPrice = price * (1 + slippagePct / 100);
        const quantity = tradeSize / fillPrice;
        const buyFee = tradeSize * feeBuyPct / 100;
        const cost = tradeSize + buyFee;
        if (cash + 0.0000001 < cost) {
          active = null;
          action = "entry_rejected";
          message = "Entry " + pair + " dibatalkan karena saldo virtual tidak cukup.";
        } else {
          cash -= cost;
          active = {
            ...active,
            status: "open",
            entry_candle: Math.floor(timestamp / timeframeSeconds) * timeframeSeconds,
            entry_time: timestamp,
            entry_price: fillPrice,
            quantity,
            remaining_quantity: quantity,
            cost_idr: cost,
            buy_fee_idr: buyFee,
            fee_sell_pct: feeSellPct,
            gross_proceeds_idr: 0,
            net_proceeds_idr: 0,
            sell_fee_idr: 0,
            realized_partial_pnl_idr: 0,
            tp1_hit: false,
            exits: [],
            entry_sequence: sequence,
          };
          action = "entry_filled";
          message = "Pending entry " + pair + " terisi dari market trade tick Indodax.";
        }
      }
    }

    if (active && active.status === "open" && action !== "entry_filled") {
      if (active.tp1_hit && !(num(active.break_even_stop_loss, NaN) > 0) &&
          num(active.remaining_quantity) > 0 && num(active.quantity) > 0) {
        active.initial_stop_loss ??= active.stop_loss;
        const remainingCost = active.cost_idr * (active.remaining_quantity / active.quantity);
        const netSellFactor = (1 - slippagePct / 100) * (1 - feeSellPct / 100);
        if (netSellFactor > 0) {
          active.break_even_stop_loss = remainingCost / (active.remaining_quantity * netSellFactor);
          active.stop_loss = active.break_even_stop_loss;
        }
      }

      if (price <= num(active.stop_loss)) {
        const stopReason = active.tp1_hit ? "BE_STOP" : "SL";
        cash += sell(active, 1, price, stopReason, slippagePct, timestamp);
        completedRecord = closeRecord(active, timestamp, timeframeSeconds);
        active = null;
        action = "trade_closed";
        message = stopReason === "BE_STOP"
          ? pair + " break-even stop tersentuh. Sisa posisi ditutup."
          : pair + " stop loss tersentuh. Posisi ditutup berdasarkan tick harga.";
      } else {
        if (!active.tp1_hit && price >= num(active.tp1)) {
          cash += sell(active, 0.5, price, "TP1", slippagePct, timestamp);
          active.tp1_hit = true;
          active.initial_stop_loss ??= active.stop_loss;
          const remainingCost = active.cost_idr * (active.remaining_quantity / active.quantity);
          const netSellFactor = (1 - slippagePct / 100) * (1 - feeSellPct / 100);
          if (active.remaining_quantity > 0 && netSellFactor > 0) {
            active.break_even_stop_loss = remainingCost / (active.remaining_quantity * netSellFactor);
            active.stop_loss = active.break_even_stop_loss;
          }
          action = "tp1_filled";
          message = pair + " TP1 tercapai. 50% posisi dijual dan SL sisanya dinaikkan ke break-even bersih.";
        }
        if (active && active.tp1_hit && price >= num(active.tp2)) {
          cash += sell(active, 1, price, "TP2", slippagePct, timestamp);
          completedRecord = closeRecord(active, timestamp, timeframeSeconds);
          active = null;
          action = "trade_closed";
          message = pair + " TP2 tercapai. Sisa posisi ditutup berdasarkan tick.";
        }
      }

      if (active && active.status === "open" && action !== "entry_filled") {
        const entryTime = num(active.entry_time ?? active.entry_candle);
        const heldSeconds = entryTime > 0 ? timestamp - entryTime : 0;
        if (heldSeconds >= SCALPING_MAX_HOLD_SECONDS) {
          cash += sell(active, 1, price, "TIME_STOP_5M", slippagePct, timestamp);
          completedRecord = closeRecord(active, timestamp, timeframeSeconds);
          active = null;
          action = "trade_closed";
          message = pair + " time stop 5 menit tercapai. Posisi ditutup pada tick pasar pertama.";
        }
      }
    }

    if (action === "none") return res.json({ ok: true, action, pair, message });

    const nextActiveTrades = activeTrades.filter((item) => item.pair !== pair);
    if (active) nextActiveTrades.push(active);
    nextActiveTrades.sort((a, b) => selectedPairs.indexOf(a.pair) - selectedPairs.indexOf(b.pair));
    const nextRealized = completedRecord ? realized + completedRecord.pnl_idr : realized;
    const nextPairStates = {
      ...pairStates,
      [pair]: {
        ...pairState,
        last_tick_sequence: sequence,
        last_tick_at: timestamp,
        last_tick_price: price,
        last_action_at: timestamp,
      },
    };
    const legacyActive = nextActiveTrades.find((item) => item.pair === selectedPairs[0]) || null;

    const statements = [{
      sql: "UPDATE paper_accounts SET cash_balance_idr = $1, realized_pnl_idr = $2, active_trades = $3::jsonb, active_trade = $4::jsonb, pair_states = $5::jsonb, last_tick_sequence = $6, last_tick_at = $7, last_tick_price = $8, last_error = NULL, updated_at = now() WHERE id = 1",
      params: [
        cash,
        nextRealized,
        JSON.stringify(nextActiveTrades),
        legacyActive ? JSON.stringify(legacyActive) : null,
        JSON.stringify(nextPairStates),
        sequence,
        timestamp,
        price,
      ],
    }];

    if (completedRecord) statements.push(insertClosedTrade(completedRecord));
    await db.transaction(statements);

    return res.json({
      ok: true,
      action,
      pair,
      message,
      tick: { pair, price, timestamp, sequence },
      cash_balance_idr: cash,
      realized_pnl_idr: nextRealized,
      active_trade: active,
      active_trades: nextActiveTrades,
      closed_trade: completedRecord,
    });
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    console.error("Paper tick execution failed", message);
    return res.status(502).json({ error: message || "Paper tick execution gagal." });
  } finally {
    try {
      await db.query("UPDATE paper_accounts SET scan_lock_until = NULL WHERE id = 1");
    } catch (unlockError) {
      console.error("Paper tick lock release failed", String(unlockError?.message || unlockError));
    }
  }
}