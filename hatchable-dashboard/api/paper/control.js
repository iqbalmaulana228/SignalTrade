import { db } from "hatchable";
import { fetchIndodaxPairs, TIMEFRAMES } from "lib/indodax-market.js";

export const access = "admin";
export const methods = ["POST"];

const STRATEGIES = new Set(["baseline", "ema200", "ema200_adx", "scalping", "ema200_macd_structured"]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function number(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export default async function (req, res) {
  const body = req.body || {};
  const action = String(body.action || "").trim().toLowerCase();
  const accountResult = await db.query("SELECT * FROM paper_accounts WHERE id = 1");
  const account = accountResult.rows[0];
  if (!account) return res.status(503).json({ error: "Paper account belum siap." });

  if (action === "pause") {
    await db.query(
      "UPDATE paper_accounts SET enabled = FALSE, updated_at = now(), last_error = NULL WHERE id = 1"
    );
    return res.json({ ok: true, enabled: false, message: "Paper scanner dijeda. Posisi virtual tetap terbuka." });
  }

  if (action === "start") {
    const lockUntil = account.scan_lock_until ? new Date(account.scan_lock_until).getTime() : 0;
    if (lockUntil > Date.now()) {
      return res.status(409).json({ error: "Paper scan sebelumnya masih berjalan. Coba Start lagi setelah scan selesai." });
    }
    await db.query(
      "UPDATE paper_accounts SET enabled = TRUE, updated_at = now(), last_error = NULL WHERE id = 1"
    );
    return res.json({ ok: true, enabled: true, message: "Paper engine multi-market aktif." });
  }

  if (action === "configure" || action === "reset") {
    if (account.enabled) {
      return res.status(409).json({ error: "Jeda paper scanner sebelum mengubah konfigurasi." });
    }
    const lockUntil = account.scan_lock_until ? new Date(account.scan_lock_until).getTime() : 0;
    if (lockUntil > Date.now()) {
      return res.status(409).json({ error: "Paper scan masih berjalan. Tunggu hingga scan selesai sebelum konfigurasi atau reset." });
    }

    const activeTrades = parseJson(account.active_trades, null) ||
      (parseJson(account.active_trade, null) ? [parseJson(account.active_trade, null)] : []);
    const tradeCountResult = await db.query("SELECT COUNT(*)::int AS n FROM paper_trades");
    const tradeCount = Number(tradeCountResult.rows[0]?.n || 0);

    let selectedPairs = Array.isArray(body.selected_pairs)
      ? body.selected_pairs
      : [body.pair || account.pair];
    selectedPairs = [...new Set(selectedPairs.map((item) => String(item || "").trim().toUpperCase()))];
    if (!selectedPairs.length || selectedPairs.length > 4 || selectedPairs.some((item) => !/^[A-Z0-9]+IDR$/.test(item))) {
      return res.status(400).json({ error: "Pilih 1 sampai 4 market IDR yang valid." });
    }

    const availablePairs = await fetchIndodaxPairs();
    const availableSymbols = new Set(availablePairs.map((item) => item.symbol));
    const unavailable = selectedPairs.filter((item) => !availableSymbols.has(item));
    if (unavailable.length) {
      return res.status(400).json({ error: "Market tidak aktif atau tidak tersedia: " + unavailable.join(", ") });
    }

    const pair = selectedPairs[0];
    const interval = String(body.interval || account.interval).trim().toLowerCase();
    const strategy = String(body.strategy || account.strategy).trim().toLowerCase();
    if (strategy === "ema200_macd_structured" && !["5m", "15m", "30m"].includes(interval)) {
      return res.status(400).json({ error: "Structured EMA200 + MACD hanya mendukung timeframe 5m, 15m, dan 30m." });
    }
    const startingCash = number(body.starting_cash_idr, Number(account.starting_cash_idr));
    const tradeSize = number(body.trade_size_idr, Number(account.trade_size_idr));
    const feeBuy = number(body.fee_buy_pct, Number(account.fee_buy_pct));
    const feeSell = number(body.fee_sell_pct, Number(account.fee_sell_pct));
    const slippage = number(body.slippage_pct, Number(account.slippage_pct));

    if (!TIMEFRAMES[interval]) return res.status(400).json({ error: "Timeframe tidak tersedia." });
    if (!STRATEGIES.has(strategy)) return res.status(400).json({ error: "Strategi tidak dikenal." });
    if (strategy === "scalping" && !["1m", "5m"].includes(interval)) {
      return res.status(400).json({ error: "Strategi Scalping hanya mendukung timeframe 1m dan 5m." });
    }
    if (!Number.isFinite(startingCash) || startingCash < 100000 || startingCash > 1000000000000) {
      return res.status(400).json({ error: "Modal simulasi harus Rp100.000 sampai Rp1 triliun." });
    }
    if (!Number.isFinite(tradeSize) || tradeSize < 10000 || tradeSize > startingCash) {
      return res.status(400).json({ error: "Ukuran order harus minimal Rp10.000 dan tidak melebihi modal simulasi." });
    }
    if (![feeBuy, feeSell].every((value) => Number.isFinite(value) && value >= 0 && value <= 5)) {
      return res.status(400).json({ error: "Fee beli dan jual harus 0% sampai 5%." });
    }
    if (!Number.isFinite(slippage) || slippage < 0 || slippage > 5) {
      return res.status(400).json({ error: "Slippage harus 0% sampai 5%." });
    }

    if (action === "configure" && activeTrades.length) {
      const sameCoreSettings =
        interval === String(account.interval).toLowerCase() &&
        strategy === String(account.strategy).toLowerCase() &&
        startingCash === Number(account.starting_cash_idr) &&
        tradeSize === Number(account.trade_size_idr) &&
        feeBuy === Number(account.fee_buy_pct) &&
        feeSell === Number(account.fee_sell_pct) &&
        slippage === Number(account.slippage_pct);
      if (!sameCoreSettings) {
        return res.status(409).json({
          error: "Tutup semua posisi aktif sebelum mengganti strategi, timeframe, atau parameter risiko."
        });
      }
      const removedOpenPairs = activeTrades.map((item) => item.pair).filter((item) => !selectedPairs.includes(item));
      if (removedOpenPairs.length) {
        return res.status(409).json({
          error: "Market dengan posisi terbuka tidak boleh dilepas dari portfolio: " + removedOpenPairs.join(", ")
        });
      }
      await db.query(
        "UPDATE paper_accounts SET pair = $1, selected_pairs = $2::jsonb, updated_at = now() WHERE id = 1",
        [pair, JSON.stringify(selectedPairs)]
      );
      return res.json({
        ok: true,
        enabled: false,
        selected_pairs: selectedPairs,
        message: "Pilihan market diperbarui. Saldo, posisi aktif, dan riwayat tetap dipertahankan."
      });
    }

    if (action === "configure" && tradeCount > 0) {
      const sameCapitalAndCosts =
        startingCash === Number(account.starting_cash_idr) &&
        tradeSize === Number(account.trade_size_idr) &&
        feeBuy === Number(account.fee_buy_pct) &&
        feeSell === Number(account.fee_sell_pct) &&
        slippage === Number(account.slippage_pct);
      if (!sameCapitalAndCosts) {
        return res.status(409).json({
          error: "Riwayat transaksi tetap disimpan. Untuk mengubah modal, ukuran order, fee, atau slippage diperlukan Reset simulation."
        });
      }
      const strategyChanged =
        interval !== String(account.interval).toLowerCase() ||
        strategy !== String(account.strategy).toLowerCase();
      await db.query(
        strategyChanged
          ? "UPDATE paper_accounts SET pair = $1, selected_pairs = $2::jsonb, interval = $3, strategy = $4, last_processed_candle = NULL, pair_states = '{}'::jsonb, updated_at = now() WHERE id = 1"
          : "UPDATE paper_accounts SET pair = $1, selected_pairs = $2::jsonb, updated_at = now() WHERE id = 1",
        strategyChanged
          ? [pair, JSON.stringify(selectedPairs), interval, strategy]
          : [pair, JSON.stringify(selectedPairs)]
      );
      return res.json({
        ok: true,
        enabled: false,
        selected_pairs: selectedPairs,
        message: strategyChanged
          ? "Strategi dan timeframe diperbarui. Saldo saat ini dan riwayat lama dipertahankan; hasil historis lama tetap tercatat sebagai strategi sebelumnya."
          : "Pilihan market diperbarui. Saldo dan seluruh riwayat tetap dipertahankan."
      });
    }

    if (action === "reset") {
      await db.transaction([
        { sql: "DELETE FROM paper_trades" },
        {
          sql: "UPDATE paper_accounts SET enabled = FALSE, pair = $1, selected_pairs = $2::jsonb, interval = $3, strategy = $4, starting_cash_idr = $5, cash_balance_idr = $5, trade_size_idr = $6, fee_buy_pct = $7, fee_sell_pct = $8, slippage_pct = $9, realized_pnl_idr = 0, last_processed_candle = NULL, active_trade = NULL, active_trades = '[]'::jsonb, pair_states = '{}'::jsonb, last_scan_at = NULL, last_tick_sequence = NULL, last_tick_at = NULL, last_tick_price = NULL, last_error = NULL, scan_lock_until = NULL, updated_at = now() WHERE id = 1",
          params: [pair, JSON.stringify(selectedPairs), interval, strategy, startingCash, tradeSize, feeBuy, feeSell, slippage],
        },
      ]);
      return res.json({ ok: true, enabled: false, selected_pairs: selectedPairs, message: "Simulasi multi-market direset. Modal virtual dan riwayat kembali ke awal." });
    }

    await db.query(
      "UPDATE paper_accounts SET pair = $1, selected_pairs = $2::jsonb, interval = $3, strategy = $4, starting_cash_idr = $5, cash_balance_idr = $5, trade_size_idr = $6, fee_buy_pct = $7, fee_sell_pct = $8, slippage_pct = $9, realized_pnl_idr = 0, last_processed_candle = NULL, active_trade = NULL, active_trades = '[]'::jsonb, pair_states = '{}'::jsonb, last_scan_at = NULL, last_tick_sequence = NULL, last_tick_at = NULL, last_tick_price = NULL, last_error = NULL, updated_at = now() WHERE id = 1",
      [pair, JSON.stringify(selectedPairs), interval, strategy, startingCash, tradeSize, feeBuy, feeSell, slippage]
    );
    return res.json({ ok: true, enabled: false, selected_pairs: selectedPairs, message: "Konfigurasi multi-market tersimpan." });
  }

  return res.status(400).json({ error: "Action harus configure, start, pause, atau reset." });
}