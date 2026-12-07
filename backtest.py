"""Backtest strategi dan rencana trading pada data historis Yahoo Finance.

Contoh pemakaian:
  python backtest.py BBCA BBRI TLKM
  python backtest.py BBCA --period 60d --interval 5m --csv hasil.csv

Aturan simulasi (dibuat konservatif):
  - Sinyal dihitung dari bar tertutup. Entry di batas atas range beli pada bar berikutnya,
    hanya jika low bar menyentuh range beli dalam MAX_FILL_BARS bar.
  - Sinyal dan entry tidak boleh melewati akhir sesi. Tidak ada posisi yang dibawa overnight.
  - Dalam satu bar, CL dicek sebelum TP (lihat exit_rules.py).
  - Saat TP1' tercapai, 50% posisi dijual. Sisanya menuju TP2 atau CL.
  - Posisi yang masih terbuka di akhir sesi ditutup di harga close bar terakhir.
  - Satu posisi per saham dalam satu waktu.
  - Biaya default: beli 0,15%, jual 0,25%. Ini perkiraan, sesuaikan dengan sekuritasmu.

Hasil backtest tidak menjamin hasil live. Data intraday Yahoo hanya tersedia sekitar 60 hari terakhir.
"""
import argparse
import csv
import math
import statistics
from dataclasses import dataclass

from config import settings
from data import fetch_bars
from exit_rules import process_bar
from strategy import MIN_BARS, add_indicators, evaluate_at

MAX_FILL_BARS = 6
DEFAULT_FEE_BUY = 0.0015
DEFAULT_FEE_SELL = 0.0025
PARTIAL_AT_TP1 = 0.5


@dataclass
class Trade:
    symbol: str
    signal_time: str
    entry_time: str
    fill: float
    stop_loss: float
    tp1: float
    tp2: float
    exits: list  # [(alasan, harga, fraksi posisi)]
    gross_r: float
    net_pct: float

    @property
    def outcome(self) -> str:
        return " + ".join(reason for reason, _, _ in self.exits)


def settle(fill: float, stop: float, exits: list, fee_buy: float, fee_sell: float) -> tuple[float, float]:
    """Hasil satu trade: (R kotor, return bersih dalam persen). Fraksi exits harus berjumlah 1."""
    risk = fill - stop
    gross_r = sum(frac * (price - fill) for _, price, frac in exits) / risk
    proceeds = sum(frac * price * (1 - fee_sell) for _, price, frac in exits)
    cost = fill * (1 + fee_buy)
    net_pct = (proceeds / cost - 1) * 100
    return gross_r, net_pct


def _make_trade(symbol: str, pos: dict, fee_buy: float, fee_sell: float) -> Trade:
    lv = pos["levels"]
    gross_r, net_pct = settle(lv.entry_high, lv.stop_loss, pos["exits"], fee_buy, fee_sell)
    return Trade(
        symbol=symbol,
        signal_time=pos["signal_time"],
        entry_time=pos["entry_time"],
        fill=lv.entry_high,
        stop_loss=lv.stop_loss,
        tp1=lv.tp1,
        tp2=lv.tp2,
        exits=list(pos["exits"]),
        gross_r=gross_r,
        net_pct=net_pct,
    )


def run_backtest(
    symbol: str,
    df,
    fee_buy: float = DEFAULT_FEE_BUY,
    fee_sell: float = DEFAULT_FEE_SELL,
    max_fill_bars: int = MAX_FILL_BARS,
) -> list[Trade]:
    if df is None or len(df) <= MIN_BARS:
        return []

    ind = add_indicators(df)
    dates = [ts.date() for ts in df.index]
    n = len(df)

    def last_of_session(pos: int) -> bool:
        return pos == n - 1 or dates[pos + 1] != dates[pos]

    trades: list[Trade] = []
    pending = None   # sinyal yang menunggu entry
    position = None  # posisi yang sedang terbuka

    for pos in range(MIN_BARS, n):
        bar = df.iloc[pos]
        low, high, close = float(bar["Low"]), float(bar["High"]), float(bar["Close"])

        # 1. kelola posisi terbuka (mulai dari bar setelah entry)
        if position is not None and pos > position["entry_pos"]:
            lv = position["levels"]

            def left() -> float:
                return 1.0 - sum(f for _, _, f in position["exits"])

            closed = False
            for ev in process_bar(lv.stop_loss, lv.tp1, lv.tp2, position["tp1_hit"], low, high):
                if ev == "TP1":
                    position["exits"].append(("TP1", lv.tp1, PARTIAL_AT_TP1))
                    position["tp1_hit"] = True
                elif ev == "TP2":
                    position["exits"].append(("TP2", lv.tp2, left()))
                    closed = True
                    break
                elif ev == "CL":
                    position["exits"].append(("CL", lv.stop_loss, left()))
                    closed = True
                    break

            if not closed and last_of_session(pos):
                position["exits"].append(("EOD", close, left()))
                closed = True

            if closed:
                trades.append(_make_trade(symbol, position, fee_buy, fee_sell))
                position = None

        # 2. entry untuk sinyal yang menunggu
        if position is None and pending is not None:
            if dates[pos] != pending["date"] or pos - pending["signal_pos"] > max_fill_bars:
                pending = None
            elif low <= pending["levels"].entry_high and not last_of_session(pos):
                position = {
                    "entry_pos": pos,
                    "entry_time": df.index[pos].isoformat(timespec="minutes"),
                    "signal_time": pending["signal_time"],
                    "levels": pending["levels"],
                    "tp1_hit": False,
                    "exits": [],
                }
                pending = None

        # 3. cari sinyal baru pada bar tertutup ini
        if position is None and pending is None and not last_of_session(pos):
            ev = evaluate_at(symbol, ind, pos)
            if ev is not None and ev.is_buy:
                pending = {
                    "signal_pos": pos,
                    "date": dates[pos],
                    "signal_time": ev.bar_time,
                    "levels": ev,
                }

    return trades


def summarize(trades: list[Trade]) -> dict:
    if not trades:
        return {"trades": 0}
    wins = [t for t in trades if t.net_pct > 0]
    losses = [t for t in trades if t.net_pct <= 0]
    gross_win = sum(t.net_pct for t in wins)
    gross_loss = -sum(t.net_pct for t in losses)

    equity = peak = max_dd = 0.0
    for t in trades:
        equity += t.net_pct
        peak = max(peak, equity)
        max_dd = max(max_dd, peak - equity)

    return {
        "trades": len(trades),
        "win_rate": len(wins) / len(trades) * 100,
        "avg_r": statistics.mean(t.gross_r for t in trades),
        "avg_net_pct": statistics.mean(t.net_pct for t in trades),
        "total_net_pct": equity,
        "profit_factor": gross_win / gross_loss if gross_loss > 0 else math.inf,
        "max_drawdown_pct": max_dd,
    }


def print_summary(label: str, s: dict) -> None:
    if s["trades"] == 0:
        print(f"{label}: tidak ada sinyal")
        return
    print(
        f"{label}: {s['trades']} trade | win rate {s['win_rate']:.1f}% | "
        f"avg R {s['avg_r']:+.2f} | avg net {s['avg_net_pct']:+.2f}% | "
        f"total net {s['total_net_pct']:+.2f}% (tanpa compounding) | "
        f"PF {s['profit_factor']:.2f} | max DD {s['max_drawdown_pct']:.2f}%"
    )


def write_csv(path: str, trades: list[Trade]) -> None:
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["symbol", "signal_time", "entry_time", "fill", "stop_loss", "tp1", "tp2",
                    "exits", "gross_r", "net_pct"])
        for t in trades:
            exits = "; ".join(f"{reason}@{price:.0f}x{frac:.2f}" for reason, price, frac in t.exits)
            w.writerow([t.symbol, t.signal_time, t.entry_time, t.fill, t.stop_loss, t.tp1, t.tp2,
                        exits, round(t.gross_r, 3), round(t.net_pct, 3)])


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description="Backtest sinyal beli dan rencana TP/CL BEI")
    parser.add_argument("symbols", nargs="+", help="kode saham, misalnya BBCA BBRI")
    parser.add_argument("--period", default="60d", help="rentang data Yahoo, misalnya 30d atau 60d")
    parser.add_argument("--interval", default=settings.bar_interval, help="interval bar, misalnya 5m")
    parser.add_argument("--fee-buy", type=float, default=DEFAULT_FEE_BUY * 100, help="biaya beli (persen)")
    parser.add_argument("--fee-sell", type=float, default=DEFAULT_FEE_SELL * 100, help="biaya jual (persen)")
    parser.add_argument("--csv", help="simpan daftar trade ke file CSV")
    args = parser.parse_args(argv)

    all_trades: list[Trade] = []
    for raw in args.symbols:
        symbol = raw.upper().removesuffix(".JK")
        df = fetch_bars(symbol, args.interval, args.period)
        if df.empty:
            print(f"{symbol}: data kosong, dilewati")
            continue
        trades = run_backtest(symbol, df, fee_buy=args.fee_buy / 100, fee_sell=args.fee_sell / 100)
        all_trades.extend(trades)
        print_summary(symbol, summarize(trades))

    print_summary("GABUNGAN", summarize(sorted(all_trades, key=lambda t: t.entry_time)))
    if args.csv:
        write_csv(args.csv, sorted(all_trades, key=lambda t: t.entry_time))
        print(f"Daftar trade disimpan ke {args.csv}")


if __name__ == "__main__":
    main()
