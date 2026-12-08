# SignalTrade

SignalTrade adalah dashboard scanner sinyal spot crypto untuk **Indodax**, dengan watchlist pair IDR, indikator teknikal, rencana Entry/TP/Stop Loss, notifikasi Telegram, dan pemeriksaan koneksi Trade API 2.0.

## Fitur

- Market data OHLCV publik Indodax melalui TradingView History API.
- Timeframe 1m, 5m, 15m, 30m, 1h, 4h, dan 1d. Timeframe 5m dibentuk dari candle 1m.
- Watchlist pair spot yang dibatasi oleh `ALLOWED_PAIRS`.
- Sinyal berdasarkan EMA crossover, RSI, lonjakan volume relatif, dan ATR.
- Rencana harga Entry Range, TP1, TP2, dan Stop Loss.
- Pemantauan level sinyal lintas hari, tanpa penutupan sesi bursa.
- Telegram notification dan dashboard status 24/7.
- Indodax Trade API 2.0 untuk pemeriksaan koneksi akun dan permission.

## Batasan eksekusi

**Auto Trade tetap OFF dan live execution tetap LOCKED.** Aplikasi saat ini menghasilkan sinyal dan memantau level harga. Pencapaian TP atau Stop Loss hanya menghasilkan perubahan status dan notifikasi, bukan order jual otomatis.

Fondasi client Trade API 2.0 dapat membaca akun serta memiliki method order, tetapi belum ada executor end-to-end yang aman untuk entry, partial fill, TP1, TP2, stop loss, restart recovery, dan rekonsiliasi posisi. Jangan menganggap indikator koneksi sebagai izin untuk menjalankan order live.

## Cara kerja scanner

1. Scheduler mengambil candle Indodax sesuai timeframe dan lookback yang dikonfigurasi.
2. Strategi menghitung EMA cepat/lambat, RSI, volume ratio, dan ATR.
3. Evaluasi dilakukan pada candle yang sudah selesai untuk menghindari sinyal berkedip pada candle berjalan.
4. Sinyal baru disimpan jika golden cross, RSI, volume, dan level risiko memenuhi aturan.
5. Sinyal dikirim ke Telegram dan dipantau sampai TP2 atau Stop Loss tercapai.
6. Scanner berjalan sesuai interval pada pasar crypto 24/7.

### Aturan sinyal

- EMA cepat memotong ke atas EMA lambat.
- RSI berada pada rentang konfigurasi.
- Volume candle lebih besar dari kelipatan rata-rata volume candle sebelumnya.
- ATR membentuk Entry Range, Stop Loss, TP1, dan TP2 dengan urutan level yang valid.

Level harga adalah estimasi strategi berbasis candle. Harga eksekusi, spread, slippage, tick size, fee, likuiditas, serta minimum order harus diperiksa terpisah sebelum trading.

## Menjalankan aplikasi

### 1. Persiapan

- Python 3.11 atau lebih baru.
- Akun Indodax jika ingin menguji koneksi akun.
- Bot Telegram jika ingin menerima notifikasi.

### 2. Instalasi

```bash
python -m venv .venv
```

Windows:

```powershell
.venv\\Scripts\\Activate.ps1
```

macOS/Linux:

```bash
source .venv/bin/activate
```

Instal dependensi:

```bash
pip install -r requirements.txt
```

Salin `.env.example` menjadi `.env`, lalu sesuaikan konfigurasi:

```env
SCHEDULER_ENABLED=true
SCAN_INTERVAL_MINUTES=5
BAR_INTERVAL=5m
LOOKBACK_PERIOD=5d
SIGNAL_COOLDOWN_MINUTES=60

DEFAULT_WATCHLIST=BTCIDR,ETHIDR,SOLIDR
ALLOWED_PAIRS=BTCIDR,ETHIDR,SOLIDR

DASHBOARD_TOKEN=
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

INDODAX_API_KEY=
INDODAX_SECRET_KEY=
INDODAX_BASE_URL=https://api.indodax.com

AUTO_TRADE_ENABLED=false
TRADING_MODE=paper
```

Pair yang bisa ditambahkan ke watchlist harus terdaftar pada `ALLOWED_PAIRS`. Format input dashboard menerima `BTC/IDR`; API menyimpan simbol kanonis `BTCIDR`.

### 3. Jalankan

```bash
uvicorn main:app --host 127.0.0.1 --port 8000
```

Buka `http://127.0.0.1:8000`.

Jalankan satu proses aplikasi saja. Scheduler berjalan di dalam proses FastAPI dan tidak dirancang untuk banyak worker.

## Endpoint dashboard

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/api/status` | Status scanner, scheduler, dan market 24/7 |
| GET | `/api/market` | Exchange, sumber data, pair allowlist, timeframe |
| GET | `/api/watchlist` | Daftar pair dan snapshot indikator |
| POST | `/api/watchlist` | Tambah pair yang diizinkan |
| PATCH | `/api/watchlist/{symbol}` | Aktif/nonaktif pair |
| DELETE | `/api/watchlist/{symbol}` | Hapus pair |
| POST | `/api/scan` | Jalankan scan manual |
| GET | `/api/signals` | Riwayat sinyal pair yang diizinkan |
| GET | `/api/trading/preflight` | Daftar blocker kesiapan trading |
| POST | `/api/trading/test-connection` | Baca akun dan permission Indodax |
| POST | `/api/telegram/test` | Kirim pesan tes Telegram |

Jika `DASHBOARD_TOKEN` diisi, endpoint API memerlukan token melalui header `X-Dashboard-Token`. Endpoint tes koneksi akun selalu mensyaratkan `DASHBOARD_TOKEN`.

## Keamanan API Indodax

Gunakan TAPIv2 API key khusus dan aktifkan hanya permission Reading serta Spot Trading bila memang dibutuhkan. Jangan aktifkan withdrawal. Simpan API key dan secret hanya dalam file lokal `.env`; jangan masukkan ke HTML, browser storage, Git, screenshot, atau chat.

Default `AUTO_TRADE_ENABLED=false` dan `TRADING_MODE=paper` tidak mengaktifkan order otomatis.

## Data dan database

- SQLite menyimpan watchlist, sinyal, status TP/SL, snapshot, dan log scan.
- Saat aplikasi pertama kali dibuka setelah migrasi, watchlist dan snapshot yang bukan bagian dari `ALLOWED_PAIRS` akan dibersihkan. Riwayat sinyal lama tetap tersimpan, tetapi endpoint dashboard hanya menampilkan pair dalam allowlist.
- Market data candle bersumber dari endpoint publik Indodax. Koneksi akun privat menggunakan kredensial TAPIv2 secara terpisah.

## Backtest

`backtest.py` memakai sumber data candle Indodax yang sama. Biaya transaksi default adalah 0 karena fee akun berbeda menurut kondisi akun dan ketentuan exchange. Masukkan fee aktual melalui `--fee-buy` dan `--fee-sell` (dalam persen) agar hasil simulasi tidak mengabaikan biaya.

```bash
python backtest.py BTCIDR ETHIDR --period 5d --interval 5m --fee-buy 0.1 --fee-sell 0.2
```

Backtest tidak memodelkan seluruh kondisi order book, partial fill, slippage, antrean limit order, atau latency. Hasilnya bukan jaminan performa live.

## Referensi

- [Indodax Public REST API dan OHLC History](https://github.com/btcid/indodax-official-api-docs/blob/master/Public-RestAPI.md)
- [Indodax Trade API 2.0 Public](https://github.com/btcid/indodax-official-api-docs/blob/master/INDODAX-TradeAPI-2-Public.md)
- [Indodax Trade API 2.0 Private](https://github.com/btcid/indodax-official-api-docs/blob/master/INDODAX-TradeAPI-2-Private.md)
- [Indodax API Key Guide](https://help.indodax.com/hc/id/articles/5315217255833-Bagaimana-Cara-Mengintegrasikan-API-INDODAX)
## Hosted dashboard source (Hatchable)

The separate browser-based trading workspace is mirrored in [`hatchable-dashboard/`](hatchable-dashboard/README.md).

This directory is a source snapshot of **SignalTrade Preview v28**. It contains its own `api/`, `lib/`, `migrations/`, and `public/` folders. Keep this runtime separate from the Python FastAPI scanner at the repository root: the Hatchable endpoints use the Hatchable database/runtime and are not served by the root Uvicorn application.

The hosted workspace includes Indodax market discovery, historical backtesting with fee/slippage assumptions, multi-market Paper Trading, and a Live Trade configuration screen. Live order submission remains locked; the dashboard source does not contain an enabled live execution flow.
