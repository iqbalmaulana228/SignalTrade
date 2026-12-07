# SignalTrade Auto Trading: Persiapan dan Batas Implementasi

## Status saat ini

Repository awal SignalTrade adalah scanner saham BEI. Perubahan fondasi ini menambahkan:
- Client REST Indodax Trade API 2.0 untuk membaca account, memeriksa order, membuat spot order, dan membatalkan order.
- HMAC-SHA256 signing, timestamp, dan recvWindow sesuai dokumentasi Trade API 2.0.
- Validasi signal, sizing berbasis batas nominal dan risk budget, serta pemeriksaan kesiapan live.
- Endpoint dashboard untuk preflight dan tes koneksi akun.

Perubahan ini **belum mengaktifkan automatic live trading**. Belum ada executor end-to-end yang menangani seluruh siklus order, partial fill, TP1, TP2, cut loss, restart recovery, serta rekonsiliasi posisi. Jangan mengaktifkan perdagangan live atau menganggap tombol koneksi sebagai otorisasi order.

## Target perilaku produk

1. Signal engine menghasilkan sinyal dengan entry range, stop loss, TP1, dan TP2.
2. Auto Trade OFF: hanya mencatat dan mengirim sinyal.
3. Auto Trade PAPER: mensimulasikan order dan posisi tanpa mengirim order ke Indodax.
4. Auto Trade LIVE: setelah preflight, risk policy, order lifecycle, recovery, dan pengujian lulus, sistem boleh menempatkan spot order atas nama pengguna.
5. Ketika pengguna mematikan Auto Trade, sistem menghentikan pembukaan posisi baru. Posisi live yang sudah terbuka tetap harus direkonsiliasi dan dikelola sesuai kebijakan exit; mematikan toggle tidak boleh diam-diam mengabaikan posisi.

## Rancangan order

### Entry

- Sinyal harus valid dan pair wajib ada di allowlist.
- Harga entry dibatasi pada entry range signal.
- Default order yang direncanakan adalah LIMIT BUY pada harga maksimum entry yang diizinkan.
- Quantity dihitung dengan batas yang lebih ketat antara maksimum nominal order dan risk budget terhadap jarak entry-stop.
- Quantity dibulatkan ke bawah sesuai quantity increment pair.
- Saldo IDR bebas dan minimum transaksi pair harus diverifikasi sebelum order dikirim.

### Exit

- TP1: realisasi sebagian posisi; default rancangan 50%.
- TP2: jual sisa posisi.
- Stop loss: keluar dari sisa posisi sesuai kebijakan risiko.
- Semua order exit harus menghitung quantity berdasarkan posisi yang benar-benar terisi, bukan quantity order awal.

Dokumentasi Trade API 2.0 mendukung LIMIT dan MARKET. STOP_LIMIT tidak tersedia menurut dokumentasi endpoint order. Karena itu, stop loss yang bergantung pada pemantauan lokal bukan proteksi exchange-side. Saat bot, jaringan, atau server mati, pemantauan tersebut tidak berjalan. Ini adalah risiko operasional utama yang wajib dipahami sebelum live.

## Invarian keselamatan

- Default mode PAPER dan Auto Trade OFF.
- Spot only; tidak ada margin, futures, leverage, atau withdrawal.
- API key hanya diberi permission Reading dan Spot Trading. Jangan aktifkan IDR & Crypto Withdrawal.
- Dashboard harus memakai token akses kuat sebelum kontrol live tersedia.
- Pair harus berada dalam allowlist.
- Setiap order memiliki client order ID unik dan tersimpan sebelum request.
- Timeout create-order bersifat ambiguous. Jangan retry secara buta. Rekonsiliasi order melalui client order ID atau daftar open orders terlebih dahulu.
- Batasi nominal tiap order, risk per trade, kerugian harian, jumlah posisi terbuka, dan jumlah order per hari.
- Periksa saldo bebas, quantity increment, minimum quantity, minimum notional, fee, spread, dan slippage.
- Matikan pembukaan order baru jika data market stale, WebSocket terputus, timestamp tidak valid, account permission berubah, atau posisi exchange tidak cocok dengan database.
- Auto Trade OFF menghentikan entry baru, bukan menghapus posisi atau order yang sudah ada.
- Tidak ada withdrawal method dalam client aplikasi.
- AI hanya memberi analisis tambahan. AI tidak boleh mengubah quantity, mengirim order, atau melewati risk policy.

## Yang harus disiapkan pengguna

### 1. Akun Indodax
- Akun Indodax aktif dan verifikasi akun selesai.
- Autentikasi dua faktor aktif.
- Dana IDR dan aset spot tersedia.
- Pair yang akan diperdagangkan dipilih terlebih dahulu.

### 2. API key Indodax
Buat TAPIv2 API key melalui https://indodax.com/trade_api.

Aktifkan hanya:
- Reading / View.
- Spot Trading (Create & Cancel Orders).

Jangan aktifkan:
- IDR & Crypto Withdrawal.
- Permission penarikan lain.

Simpan API key dan secret secara lokal dalam file .env. Jangan kirim credential ke chat, commit ke Git, menaruhnya di HTML, atau memasukkannya ke screenshot.

### 3. Runtime / hosting
- Komputer atau server yang stabil dan selalu aktif saat live trading diizinkan.
- Koneksi internet kabel/stabil, sinkronisasi waktu sistem, restart policy, dan pemantauan proses.
- Alamat IP server tetap untuk pembatasan akses jika konfigurasi akun/API membutuhkannya.
- HTTPS dan dashboard token kuat jika dashboard diakses dari luar komputer lokal.
- Backup database dan log, dengan prosedur pemulihan setelah restart.

### 4. Kebijakan trading yang perlu ditetapkan

Nilai berikut harus ditetapkan sebelum live:
- Pair allowlist.
- Timeframe strategi.
- Maksimum IDR per order.
- Risk budget IDR per trade.
- Maksimum kerugian harian.
- Maksimum posisi terbuka.
- Maksimum order per hari.
- Entry order expiry.
- TP1 partial percentage.
- Kebijakan saat data feed terputus.
- Kebijakan saat ada order/posisi manual di akun yang sama.

Default konservatif di .env.example hanyalah contoh konfigurasi awal, bukan rekomendasi investasi.

### 5. AI (opsional)
- Gemini API key untuk analisis.
- Provider fallback bila diperlukan.
- AI boleh memberikan opini, skenario, dan ringkasan risiko.
- AI tidak menjadi otoritas eksekusi; hanya signal engine dan risk engine yang boleh meloloskan order.

## Tahapan sebelum LIVE

1. Validasi koneksi read-only dan account permission.
2. Uji market data real-time dan candle aggregator.
3. Jalankan PAPER selama beberapa hari pasar aktif.
4. Bandingkan semua simulated order dengan order book dan transaksi aktual.
5. Uji partial fill, order ditolak, timeout ambigu, cancel, disconnect, restart, dan kondisi gap harga.
6. Rekonsiliasi database dengan account balance, open orders, dan trade history.
7. Uji kill switch dan recovery.
8. Baru lakukan live pilot dengan nominal yang sangat kecil sesuai batas risiko yang ditetapkan pengguna.

## API yang sudah tersedia di fondasi

- GET /api/trading/preflight: daftar blocker dan kesiapan konfigurasi.
- POST /api/trading/test-connection: memvalidasi koneksi dan membaca permission akun. Endpoint ini tidak membuat order.

## Referensi resmi

- Indodax API docs: https://github.com/btcid/indodax-official-api-docs
- Trade API 2.0 Private: https://github.com/btcid/indodax-official-api-docs/blob/master/INDODAX-TradeAPI-2-Private.md
- Market Data WebSocket: https://github.com/btcid/indodax-official-api-docs/blob/master/Marketdata-websocket.md
- Deadman Switch: https://github.com/btcid/indodax-official-api-docs/blob/master/Deadman-switch.md
