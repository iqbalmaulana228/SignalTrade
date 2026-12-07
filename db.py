"""Penyimpanan SQLite: watchlist, sinyal (termasuk status TP/CL), snapshot indikator, dan log scan."""
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta

from config import settings
from market import now_wib

SCHEMA = """
CREATE TABLE IF NOT EXISTS watchlist (
    symbol TEXT PRIMARY KEY,
    active INTEGER NOT NULL DEFAULT 1,
    added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    created_at TEXT NOT NULL,
    bar_time TEXT NOT NULL,
    price REAL NOT NULL,
    rsi REAL,
    volume_ratio REAL,
    ema_fast REAL,
    ema_slow REAL,
    atr REAL,
    entry_low REAL,
    entry_high REAL,
    stop_loss REAL,
    tp1 REAL,
    tp2 REAL,
    reasons TEXT,
    sent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    tp1_hit INTEGER NOT NULL DEFAULT 0,
    closed_at TEXT,
    exit_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_signals_symbol_time ON signals(symbol, created_at);
CREATE TABLE IF NOT EXISTS snapshots (
    symbol TEXT PRIMARY KEY,
    updated_at TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scan_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    symbols_scanned INTEGER NOT NULL,
    signals_found INTEGER NOT NULL,
    errors TEXT
);
"""

# Kolom yang ditambahkan setelah versi awal. Untuk database lama, kolom ini ditambahkan otomatis.
ADDED_SIGNAL_COLUMNS = {
    "atr": "REAL",
    "entry_low": "REAL",
    "entry_high": "REAL",
    "stop_loss": "REAL",
    "tp1": "REAL",
    "tp2": "REAL",
    "status": "TEXT NOT NULL DEFAULT 'open'",
    "tp1_hit": "INTEGER NOT NULL DEFAULT 0",
    "closed_at": "TEXT",
    "exit_reason": "TEXT",
}


@contextmanager
def connect():
    conn = sqlite3.connect(settings.db_path, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def _now() -> str:
    return now_wib().isoformat(timespec="seconds")


def init_db() -> None:
    """Buat tabel, tambahkan kolom baru untuk database lama, dan isi watchlist awal."""
    with connect() as conn:
        conn.executescript(SCHEMA)
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(signals)")}
        for column, col_type in ADDED_SIGNAL_COLUMNS.items():
            if column not in existing:
                conn.execute(f"ALTER TABLE signals ADD COLUMN {column} {col_type}")

        allowed = tuple(settings.allowed_pairs)
        if allowed:
            placeholders = ",".join("?" for _ in allowed)
            conn.execute(f"DELETE FROM watchlist WHERE symbol NOT IN ({placeholders})", allowed)
            conn.execute(f"DELETE FROM snapshots WHERE symbol NOT IN ({placeholders})", allowed)

        count = conn.execute("SELECT COUNT(*) FROM watchlist").fetchone()[0]
        if count == 0:
            defaults = [s for s in settings.default_watchlist if s in set(allowed)]
            conn.executemany(
                "INSERT OR IGNORE INTO watchlist(symbol, active, added_at) VALUES (?, 1, ?)",
                [(s, _now()) for s in defaults],
            )


# ---------- watchlist ----------

def list_watchlist() -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT symbol, active, added_at FROM watchlist ORDER BY symbol"
        ).fetchall()
    return [{**dict(r), "active": bool(r["active"])} for r in rows]


def active_symbols() -> list[str]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT symbol FROM watchlist WHERE active = 1 ORDER BY symbol"
        ).fetchall()
    return [r["symbol"] for r in rows]


def add_symbol(symbol: str) -> None:
    with connect() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO watchlist(symbol, active, added_at) VALUES (?, 1, ?)",
            (symbol, _now()),
        )


def set_active(symbol: str, active: bool) -> bool:
    with connect() as conn:
        cur = conn.execute(
            "UPDATE watchlist SET active = ? WHERE symbol = ?", (1 if active else 0, symbol)
        )
        return cur.rowcount > 0


def remove_symbol(symbol: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM watchlist WHERE symbol = ?", (symbol,))
        conn.execute("DELETE FROM snapshots WHERE symbol = ?", (symbol,))


# ---------- sinyal ----------

def in_cooldown(symbol: str, minutes: int) -> bool:
    if minutes <= 0:
        return False  # cooldown dimatikan
    cutoff = (now_wib() - timedelta(minutes=minutes)).isoformat(timespec="seconds")
    with connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM signals WHERE symbol = ? AND created_at >= ? LIMIT 1",
            (symbol, cutoff),
        ).fetchone()
    return row is not None


def save_signal(d: dict) -> int:
    with connect() as conn:
        cur = conn.execute(
            """INSERT INTO signals
               (symbol, created_at, bar_time, price, rsi, volume_ratio, ema_fast, ema_slow,
                atr, entry_low, entry_high, stop_loss, tp1, tp2, reasons, sent)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)""",
            (
                d["symbol"],
                _now(),
                d["bar_time"],
                d["price"],
                d["rsi"],
                d["volume_ratio"],
                d["ema_fast"],
                d["ema_slow"],
                d.get("atr"),
                d.get("entry_low"),
                d.get("entry_high"),
                d.get("stop_loss"),
                d.get("tp1"),
                d.get("tp2"),
                json.dumps(d.get("reasons", []), ensure_ascii=False),
            ),
        )
        return cur.lastrowid


def mark_signal_sent(signal_id: int) -> None:
    with connect() as conn:
        conn.execute("UPDATE signals SET sent = 1 WHERE id = ?", (signal_id,))


def open_tracked_signals() -> list[dict]:
    """Sinyal yang masih dipantau: status 'open' atau 'tp1' dan punya level lengkap."""
    with connect() as conn:
        rows = conn.execute(
            """SELECT * FROM signals
               WHERE status IN ('open', 'tp1')
                 AND stop_loss IS NOT NULL AND tp1 IS NOT NULL AND tp2 IS NOT NULL
                 AND symbol IN (""" + ",".join("?" for _ in settings.allowed_pairs) + """)
               ORDER BY id""",
            tuple(settings.allowed_pairs),
        ).fetchall()
    return [{**dict(r), "tp1_hit": bool(r["tp1_hit"])} for r in rows]


def set_signal_status(
    signal_id: int,
    status: str,
    *,
    tp1_hit: bool | None = None,
    closed_at: str | None = None,
    exit_reason: str | None = None,
) -> None:
    with connect() as conn:
        conn.execute(
            """UPDATE signals SET
                 status = ?,
                 tp1_hit = COALESCE(?, tp1_hit),
                 closed_at = COALESCE(?, closed_at),
                 exit_reason = COALESCE(?, exit_reason)
               WHERE id = ?""",
            (status, None if tp1_hit is None else int(tp1_hit), closed_at, exit_reason, signal_id),
        )


def recent_signals(limit: int = 50) -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM signals ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["reasons"] = json.loads(d["reasons"] or "[]")
        d["sent"] = bool(d["sent"])
        d["tp1_hit"] = bool(d["tp1_hit"])
        result.append(d)
    return result


# ---------- snapshot indikator ----------

def upsert_snapshot(symbol: str, data: dict) -> None:
    with connect() as conn:
        conn.execute(
            """INSERT INTO snapshots(symbol, updated_at, data) VALUES (?, ?, ?)
               ON CONFLICT(symbol) DO UPDATE SET updated_at = excluded.updated_at,
               data = excluded.data""",
            (symbol, _now(), json.dumps(data, ensure_ascii=False)),
        )


def all_snapshots() -> dict[str, dict]:
    with connect() as conn:
        rows = conn.execute("SELECT symbol, data FROM snapshots").fetchall()
    return {r["symbol"]: json.loads(r["data"]) for r in rows}


# ---------- log scan ----------

def log_scan_run(started: datetime, finished: datetime, scanned: int, found: int, errors: list[str]) -> None:
    with connect() as conn:
        conn.execute(
            """INSERT INTO scan_runs(started_at, finished_at, symbols_scanned, signals_found, errors)
               VALUES (?, ?, ?, ?, ?)""",
            (
                started.isoformat(timespec="seconds"),
                finished.isoformat(timespec="seconds"),
                scanned,
                found,
                json.dumps(errors, ensure_ascii=False),
            ),
        )
        # simpan 500 log terakhir saja
        conn.execute(
            "DELETE FROM scan_runs WHERE id NOT IN (SELECT id FROM scan_runs ORDER BY id DESC LIMIT 500)"
        )


def last_scan_run() -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1").fetchone()
    if row is None:
        return None
    d = dict(row)
    d["errors"] = json.loads(d["errors"] or "[]")
    return d
