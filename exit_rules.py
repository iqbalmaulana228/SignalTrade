"""Aturan keluar posisi (TP1, TP2, CL). Dipakai bersama oleh tracker live dan backtest,
supaya hasil backtest dan notifikasi live memakai logika yang sama.

Urutan dalam satu bar (konservatif, karena urutan harga di dalam bar tidak diketahui):
  1. Jika low menyentuh CL, hasilnya CL. TP di bar yang sama diabaikan.
  2. Jika TP1 belum tercapai dan high menyentuh TP1, hasilnya TP1.
  3. Jika TP1 sudah tercapai (di bar ini atau sebelumnya) dan high menyentuh TP2, hasilnya TP2.
"""


def process_bar(stop_loss: float, tp1: float, tp2: float, tp1_hit: bool, low: float, high: float) -> list[str]:
    """Kembalikan daftar event berurutan untuk satu bar: subset dari ["CL"], ["TP1", "TP2"], dst."""
    if low <= stop_loss:
        return ["CL"]

    events: list[str] = []
    hit = tp1_hit
    if not hit and high >= tp1:
        events.append("TP1")
        hit = True
    if hit and high >= tp2:
        events.append("TP2")
    return events
