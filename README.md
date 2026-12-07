<div align="center">

# SignalTrade

**BEI signal scanner · technical strategy · Telegram alerts · backtesting**

[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/API-FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Storage](https://img.shields.io/badge/Storage-SQLite-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Market](https://img.shields.io/badge/Market-BEI%20%2F%20IDX-140A9A)](https://www.idx.co.id/)

Aplikasi pemindai saham Bursa Efek Indonesia berbasis Python. SignalTrade membaca data OHLCV, mengevaluasi aturan teknikal pada candle yang sudah ditutup, menyimpan sinyal, dan mengirim ringkasan ke Telegram.

</div>

---


## Indodax dan Auto Trading

SignalTrade awalnya merupakan scanner saham BEI. Fondasi integrasi Indodax Trade API 2.0 ditambahkan pada branch auto-trading: signed request HMAC-SHA256, pembacaan account, pembuatan dan pembatalan spot order, validasi signal, sizing berdasarkan batas nominal dan anggaran risiko, serta endpoint pemeriksaan koneksi.

**Status implementasi:** ini belum merupakan auto-trading live end-to-end. Integrasi market WebSocket/candle builder, persistent order lifecycle, partial fill, TP1/TP2, cut loss, restart recovery, rekonsiliasi posisi, dan pengujian live belum selesai. Default tetap PAPER dan Auto Trade OFF. Jangan menganggap tombol tes koneksi sebagai otorisasi order.

Dokumentasi persiapan, permission API, batas risiko, dan tahapan uji ada di [docs/AUTO_TRADING.md](docs/AUTO_TRADING.md).

Endpoint fondasi:
- GET /api/trading/preflight: daftar blocker konfigurasi live.
- POST /api/trading/test-connection: membaca account dan permission API; tidak membuat order.

API key harus berupa TAPIv2 khusus dengan permission Reading dan Spot Trading. Jangan memberikan permission withdrawal. API secret hanya disimpan di .env.

## Ikhtisar

SignalTrade menjalankan pemindaian watchlist secara berkala selama jam bursa. Dashboard FastAPI menyediakan kontrol watchlist dan ringkasan status, sedangkan modul backtest menguji aturan strategi pada data historis.

| Area | Kemampuan |
|---|---|
| Market data | OHLCV saham BEI melalui Yahoo Finance (`.JK`) |
| Signal engine | EMA 9/21, RSI 14, volume relatif, dan ATR 14 |
| Trade plan | Range beli, cut loss, TP1, dan TP2 dengan pembulatan fraksi harga BEI |
| Monitoring | Status sinyal, trigger TP/CL, dan penutupan akhir sesi |
| Notification | Pesan sinyal dan perubahan status melalui Telegram |
| Dashboard | Status scheduler, jam bursa, watchlist, snapshot indikator, dan histori sinyal |
| Backtesting | Simulasi entry/exit, biaya transaksi, statistik performa, dan ekspor CSV |
| Persistence | SQLite untuk watchlist, sinyal, snapshot, dan log scan |

> **Batas eksekusi:** SignalTrade adalah *decision-support tool*. Aplikasi ini tidak terhubung ke API broker dan tidak mengirim, mengubah, atau membatalkan order saham.

## Tampilan sistem

Dashboard menyajikan empat indikator operasional dan dua tabel utama: watchlist beserta snapshot indikator, serta histori sinyal dengan level harga dan statusnya.

```mermaid
flowchart TB
    subgraph UI["Presentation"]
        DASH["Web dashboard<br/>static/index.html"]
        API["FastAPI<br/>REST endpoints"]
    end

    subgraph ENGINE["SignalTrade engine"]
        SCHED["APScheduler"]
        SCAN["Scanner"]
        DATA["Yahoo Finance<br/>OHLCV"]
        STRAT["Strategy engine<br/>EMA · RSI · Volume · ATR"]
        TRACK["TP / CL tracker"]
        BT["Backtest CLI"]
    end

    subgraph SERVICES["Services"]
        DB[("SQLite")]
        TG["Telegram Bot API"]
    end

    DASH --> API
    API --> SCAN
    SCHED --> SCAN
    SCAN --> DATA
    DATA --> STRAT
    STRAT --> DB
    SCAN --> TG
    SCAN --> TRACK
    TRACK --> DB
    TRACK --> TG
    BT --> DATA
    BT --> STRAT
```

## Alur pemindaian

```mermaid
sequenceDiagram
    autonumber
    participant Scheduler
    participant Scanner
    participant Market as Market Clock
    participant Yahoo as Yahoo Finance
    participant Strategy
    participant SQLite
    participant Telegram
    participant Tracker

    Scheduler->>Scanner: run_scan()
    Scanner->>Market: is_market_open()
    alt Bursa tutup
        Market-->>Scanner: closed
        Scanner-->>Scheduler: skipped
    else Bursa buka atau force=true
        Market-->>Scanner: open
        loop Setiap saham aktif
            Scanner->>Yahoo: fetch OHLCV
            Yahoo-->>Scanner: DataFrame
            Scanner->>Strategy: evaluate(closed bars)
            Strategy-->>Scanner: indikator + evaluasi
            Scanner->>SQLite: update snapshot
            opt Sinyal beli baru dan cooldown selesai
                Scanner->>SQLite: save signal
                Scanner->>Telegram: send signal
                opt Pesan terkirim
                    Scanner->>SQLite: mark sent
                end
            end
        end
        Scanner->>Tracker: check open signals
        Tracker->>SQLite: update TP / CL / expired
        Tracker->>Telegram: send event notification
        Scanner->>SQLite: save scan log
    end
```

Pemindaian manual dari dashboard menggunakan fungsi scanner yang sama dengan scheduler. Sebuah lock mencegah dua pemindaian berjalan bersamaan. Data untuk setiap simbol di-cache selama satu siklus scan sehingga tidak diminta dua kali ketika scanner dan tracker membutuhkan simbol yang sama.

## Strategi sinyal

Evaluasi menggunakan candle yang telah selesai. Bar terakhir yang masih berjalan tidak dipakai agar kondisi indikator tidak berubah-ubah di tengah interval.

Semua syarat berikut harus terpenuhi:

| Komponen | Aturan default | Makna |
|---|---:|---|
| EMA crossover | EMA 9 menembus ke atas EMA 21 | Golden cross pada bar evaluasi |
| RSI | RSI 14 berada di 40–70 | Membatasi kondisi momentum |
| Relative volume | Volume bar ≥ 1,5× rerata 20 bar sebelumnya | Konfirmasi aktivitas volume |
| Trade plan | Level harga harus valid dan berurutan | CL < range beli < TP1 < TP2 |

Rata-rata volume memakai `rolling(20).mean().shift(1)`, sehingga volume candle yang sedang diuji tidak masuk ke pembandingnya.

### Perhitungan level harga

Level dihitung dari harga penutupan candle sinyal dan ATR 14:

| Level | Rumus default |
|---|---|
| Batas bawah beli | Harga sinyal − 0,3 × ATR |
| Batas atas beli | Harga sinyal + 0,2 × ATR |
| Cut loss (CL) | Harga sinyal − 1,5 × ATR |
| TP1 | Harga sinyal + 1,5 × risiko |
| TP2 | Harga sinyal + 3 × risiko |

`Risiko = harga sinyal − CL`.

Contoh ilustratif saat harga sinyal Rp10.000 dan ATR Rp100:

```mermaid
flowchart LR
    CL["CL<br/>Rp9.850"] --> EL["Batas bawah<br/>Rp9.975"]
    EL --> EH["Batas atas<br/>Rp10.025"]
    EH --> TP1["TP1<br/>Rp10.225"]
    TP1 --> TP2["TP2<br/>Rp10.450"]
```

Sebelum disimpan, level dibulatkan ke fraksi harga (tick size) yang dipakai pada kode:

| Harga saham | Tick |
|---:|---:|
| Di bawah Rp200 | Rp1 |
| Rp200 sampai di bawah Rp500 | Rp2 |
| Rp500 sampai di bawah Rp2.000 | Rp5 |
| Rp2.000 sampai di bawah Rp5.000 | Rp10 |
| Rp5.000 ke atas | Rp25 |

Sinyal ditolak apabila ATR tidak valid atau hasil pembulatan membuat urutan level tidak valid. Nilai strategi berada di `config.py`.

### Siklus status sinyal

```mermaid
stateDiagram-v2
    [*] --> open: Sinyal dibuat
    open --> tp1: Harga menyentuh TP1
    open --> cl: Harga menyentuh CL
    open --> expired: Akhir sesi
    tp1 --> tp2: Harga menyentuh TP2
    tp1 --> cl: Harga menyentuh CL
    tp1 --> expired: Akhir sesi
    tp2 --> [*]
    cl --> [*]
    expired --> [*]
```

Aturan monitoring:

- Hanya candle tertutup setelah candle sinyal, pada tanggal yang sama, yang dievaluasi.
- Bar sinyal dan bar terakhir yang masih berjalan dilewati.
- TP1 menandai rencana realisasi 50% posisi. Sisa posisi dipantau menuju TP2 atau CL.
- TP2 atau CL menutup sinyal.
- Sinyal yang belum selesai ditutup otomatis pada akhir sesi, pukul 16.00 WIB.
- Dalam candle yang sama, CL diperiksa sebelum TP. Jika CL dan target profit sama-sama tersentuh, hasilnya dianggap CL.
- Status dan waktu penutupan tersimpan di SQLite agar setiap event tidak dikirim berulang pada pemindaian berikutnya.

## Backtesting

Backtest menggunakan fungsi indikator, evaluasi sinyal, dan aturan exit yang sama dengan scanner/tracker sejauh didukung simulasi historis. Jalankan dari root proyek:

```bash
python backtest.py BBCA BBRI TLKM
python backtest.py BBCA --period 60d --interval 5m
python backtest.py BBCA BBRI --period 60d --interval 5m --csv results.csv
```

| Parameter | Default | Keterangan |
|---|---:|---|
| Entry fill | Batas atas range beli | Entry pada candle berikutnya jika low menyentuh batas atas range dalam maksimal 6 bar |
| TP1 | 50% posisi | Sisa posisi diteruskan |
| Biaya beli | 0,15% | Dapat diubah melalui `--fee-buy` |
| Biaya jual | 0,25% | Dapat diubah melalui `--fee-sell` |
| Exit akhir sesi | Close bar terakhir sesi | Posisi tidak dibawa overnight |
| Prioritas exit intrabar | CL sebelum TP | Asumsi konservatif saat urutan pergerakan harga tidak diketahui |

Metrik keluaran meliputi jumlah trade, win rate, rata-rata R, rata-rata return bersih, total return bersih, profit factor, dan max drawdown. Return total dihitung tanpa compounding.

Backtest bukan bukti bahwa strategi akan menghasilkan performa serupa pada kondisi live. Hasil dipengaruhi rentang data, kualitas data, asumsi fill, biaya, dan perubahan kondisi pasar. Data intraday Yahoo Finance memiliki keterbatasan histori dan kelengkapan.

## Instalasi

**Kebutuhan:** Python 3.10 atau lebih baru.

```bash
git clone https://github.com/iqbalmaulana228/SignalTrade.git
cd SignalTrade

python -m venv .venv

# Windows PowerShell
.venv\Scripts\Activate.ps1

# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt
```

Buat konfigurasi lokal dari template:

```bash
# Windows PowerShell
Copy-Item .env.example .env

# macOS / Linux
cp .env.example .env
```

### Konfigurasi environment

| Variabel | Default | Fungsi |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | kosong | Token Telegram Bot |
| `TELEGRAM_CHAT_ID` | kosong | Tujuan pesan Telegram |
| `DASHBOARD_TOKEN` | kosong | Token akses API dashboard; wajib diisi jika API diekspos ke jaringan |
| `SCHEDULER_ENABLED` | `true` | Mengaktifkan scheduler otomatis |
| `SCAN_INTERVAL_MINUTES` | `5` | Jarak antar pemindaian |
| `BAR_INTERVAL` | `5m` | Interval candle Yahoo Finance |
| `LOOKBACK_PERIOD` | `5d` | Rentang data yang diminta setiap scan |
| `SIGNAL_COOLDOWN_MINUTES` | `60` | Jeda sinyal per simbol |
| `DEFAULT_WATCHLIST` | `BBCA,BBRI,BMRI,TLKM,ASII,ANTM,ADRO` | Watchlist awal saat tabel masih kosong |
| `EXTRA_HOLIDAYS` | kosong | Tanggal libur tambahan, format `YYYY-MM-DD`, dipisahkan koma |
| `DB_PATH` | `bot.db` di folder proyek | Lokasi file SQLite |

Parameter strategi yang tidak diekspos sebagai environment variable berada di `config.py`: EMA 9/21, RSI 14 (40–70), volume lookback 20 bar, multiplier 1,5, ATR 14, batas range beli, stop multiplier, dan rasio reward TP1/TP2.

### Telegram

1. Buat bot melalui [@BotFather](https://t.me/BotFather) dan simpan token ke `TELEGRAM_BOT_TOKEN`.
2. Kirim pesan ke bot tersebut.
3. Ambil `chat_id` melalui Telegram Bot API `getUpdates`, lalu isi `TELEGRAM_CHAT_ID`.
4. Jalankan aplikasi dan gunakan endpoint **Tes Telegram** pada dashboard.

Token bot adalah rahasia. Simpan hanya di `.env`; jangan commit atau membagikannya.

### Menjalankan aplikasi

```bash
uvicorn main:app --host 127.0.0.1 --port 8000
```

Buka [http://127.0.0.1:8000](http://127.0.0.1:8000). Database dan tabel akan dibuat otomatis ketika aplikasi mulai berjalan. Jika scheduler aktif, pemindaian pertama dijadwalkan saat startup lalu berulang sesuai `SCAN_INTERVAL_MINUTES`; pemindaian di luar jam bursa dilewati.

> Jalankan satu proses saja. Jangan gunakan `--reload` atau beberapa worker karena scheduler dijalankan di dalam proses aplikasi.

### Jam bursa yang dipakai

`market.py` menggunakan zona waktu `Asia/Jakarta`, hari Senin–Jumat, dengan sesi:

| Sesi | Jam |
|---|---|
| I | 09.00–12.00 WIB |
| II | 13.30–16.00 WIB |

Akhir pekan dan tanggal yang tercantum di `EXTRA_HOLIDAYS` dilewati. Kalender hari libur tidak diambil otomatis dari BEI, sehingga tanggal libur tambahan harus dipelihara melalui konfigurasi.

## Dashboard dan API

Dashboard tersedia pada `/`. Endpoint API berikut berada di bawah prefix `/api`:

| Method | Endpoint | Fungsi |
|---|---|---|
| `GET` | `/api/status` | Jam bursa, status scheduler, Telegram, scan terakhir, scan berikutnya |
| `GET` | `/api/watchlist` | Watchlist dan snapshot indikator |
| `POST` | `/api/watchlist` | Menambahkan simbol |
| `PATCH` | `/api/watchlist/{symbol}` | Mengaktifkan atau menonaktifkan simbol |
| `DELETE` | `/api/watchlist/{symbol}` | Menghapus simbol dan snapshot-nya |
| `GET` | `/api/signals?limit=50` | Histori sinyal, maksimum 500 |
| `POST` | `/api/scan` | Menjalankan scan manual |
| `POST` | `/api/scan?force=true` | Scan manual tanpa pemeriksaan jam bursa, untuk pengujian |
| `POST` | `/api/telegram/test` | Mengirim pesan uji Telegram |

Untuk request terproteksi, API menerima token melalui header `X-Dashboard-Token`. Dashboard juga mendukung parameter `?token=...` untuk menyimpan token di `sessionStorage` dan mengirimkannya sebagai header.

### Akses jaringan

Secara default, `DASHBOARD_TOKEN` kosong. Konfigurasi tersebut hanya sesuai untuk penggunaan lokal dengan bind `127.0.0.1`. Jika aplikasi perlu diakses dari perangkat lain:

- Isi `DASHBOARD_TOKEN` dengan nilai acak yang kuat.
- Batasi akses jaringan dan gunakan HTTPS melalui reverse proxy.
- Jangan membagikan URL dashboard yang memuat token.
- Jangan bind ke `0.0.0.0` tanpa kontrol akses dan konfigurasi jaringan yang sesuai.

Token dashboard adalah shared secret sederhana, bukan sistem akun atau role-based access control.

## Penyimpanan data

SQLite menyimpan empat kelompok data utama:

```mermaid
erDiagram
    WATCHLIST {
        text symbol PK
        integer active
        text added_at
    }

    SIGNALS {
        integer id PK
        text symbol
        text created_at
        text bar_time
        real price
        real rsi
        real volume_ratio
        real ema_fast
        real ema_slow
        real atr
        real entry_low
        real entry_high
        real stop_loss
        real tp1
        real tp2
        text status
        integer tp1_hit
        text closed_at
        text exit_reason
        integer sent
    }

    SNAPSHOTS {
        text symbol PK
        text updated_at
        text data
    }

    SCAN_RUNS {
        integer id PK
        text started_at
        text finished_at
        integer symbols_scanned
        integer signals_found
        text errors
    }
```

| Tabel | Isi |
|---|---|
| `watchlist` | Simbol saham dan status aktif |
| `signals` | Snapshot indikator saat sinyal, level rencana, status, dan status pengiriman |
| `snapshots` | Evaluasi indikator terakhir per simbol |
| `scan_runs` | Ringkasan scan, jumlah simbol, jumlah sinyal, dan error |

`db.init_db()` membuat skema saat startup dan menambahkan kolom sinyal yang belum ada pada database versi sebelumnya. Maksimal 500 log scan terbaru dipertahankan.

## Struktur proyek

```text
SignalTrade/
├── main.py              # FastAPI app, REST API, lifecycle, scheduler
├── config.py            # Environment dan parameter strategi
├── market.py            # Jam bursa dan zona waktu WIB
├── data.py              # Adapter data Yahoo Finance
├── strategy.py          # Indikator, evaluasi sinyal, trade plan
├── scanner.py           # Orkestrasi pemindaian
├── tracker.py           # Pemantauan sinyal aktif
├── exit_rules.py        # Prioritas event CL / TP1 / TP2
├── notifier.py          # Formatter dan Telegram Bot API
├── db.py                # SQLite persistence
├── backtest.py          # Backtest CLI dan ekspor CSV
├── requirements.txt
├── .env.example
├── .gitignore
├── static/
│   └── index.html       # Dashboard web
└── tests/
    ├── conftest.py
    ├── test_api.py
    ├── test_backtest.py
    ├── test_market_and_db.py
    ├── test_plan.py
    ├── test_scanner.py
    ├── test_strategy.py
    └── test_tracking.py
```

## Pengujian

Jalankan seluruh test dari root proyek setelah dependensi terpasang:

```bash
pytest -q
```

Test suite mencakup indikator dan kondisi sinyal, pembentukan level harga, aturan TP/CL, scanner, API, database, serta simulasi backtest.

## Batasan dan risiko

- **Data bukan real-time.** Integrasi saat ini menggunakan Yahoo Finance. Data BEI dapat tertunda, tidak lengkap, atau gagal diambil. Kualitas sinyal bergantung pada sumber data.
- **Tidak ada integrasi broker.** Seluruh order, ukuran posisi, dan keputusan transaksi tetap dilakukan manual.
- **Kalender bursa manual.** Akhir pekan dideteksi, tetapi hari libur tambahan harus dimasukkan ke `EXTRA_HOLIDAYS`.
- **Satu posisi per simbol pada backtest.** Backtest membatasi satu posisi aktif per saham dan tidak membawa posisi overnight.
- **Asumsi simulasi.** Fill, urutan harga intrabar, biaya, dan likuiditas nyata dapat berbeda dari hasil simulasi.
- **Bukan rekomendasi investasi.** Sinyal teknikal dan hasil historis bukan jaminan keuntungan. Lakukan validasi independen dan pahami risiko sebelum mengambil keputusan.

---

<div align="center">

Built for experimentation with Indonesian equity market data.

</div>
