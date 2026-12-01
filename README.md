# STICKER SOUND BOT

Sistem bot WhatsApp otomatis untuk pembuatan stiker statis, animated sticker, dan **Sound Sticker** dari link TikTok, video langsung, gambar, serta audio/voice note — lengkap dengan dashboard administrasi, sistem multi-admin RBAC, analitik pengguna, antrean broadcast, laporan bug, dan konfigurasi Railway deployment.

---

## Ringkasan Pemeriksaan Teknis & Kompatibilitas (Baileys & Media Engine)

- **Runtime**: Node.js 22 LTS (`v22.x`)
- **WhatsApp Library**: `@whiskeysockets/baileys` (`7.0.0`)
  - `requestPairingCode`: Tersedia pada `WASocket` dan digunakan sebagai prioritas utama koneksi saat belum terdaftar.
  - `QR Fallback`: Tersedia via event `connection.update` dan `qrcode`.
  - `useMultiFileAuthState`: Menyimpan kredensial persisten pada `AUTH_DIR` (`/app/data/auth` pada Railway Volume).
  - `downloadMediaMessage`: Tersedia untuk mengunduh media gambar, video, dan audio WhatsApp.
- **Media Engine**:
  - **FFmpeg + `libwebp_anim` + `libopus`**: Terverifikasi untuk konversi video → animated WebP (maks 512×512 tanpa audio stream) dan audio → OGG/Opus (`audio/ogg; codecs=opus`, tanpa video/cover art).
  - **Sharp**: Terverifikasi untuk konversi gambar → WebP 512×512 transparan + injeksi metadata EXIF stiker.
- **Status Dukungan Sound Sticker (`src/server/bot/soundStickerAdapter.ts`)**:
  - Pemeriksaan terhadap `WAProto/index.js` pada `@whiskeysockets/baileys@7.0.0` menunjukkan `proto.Message` berhenti di field 114 dan **belum menyertakan field 134 secara native**.
  - Adapter terisolasi (`encodeExperimentalField134Wrapper`) disiapkan tanpa memodifikasi `node_modules`. Apabila `SOUND_STICKERS_ENABLED=false` atau koneksi/versi Baileys belum mendukung pengiriman native field 134, sistem secara otomatis menjalankan **fallback aman**: mengirim animated/static WebP sticker + pesan audio OGG/Opus terpisah beserta pemberitahuan ke pengguna.

---

## Struktur Proyek

- `server.ts` — Entrypoint tunggal (Express HTTP server + Vite/static dashboard + Baileys WhatsApp bot).
- `src/server/config.ts` — Konfigurasi environment & path Railway Volume.
- `src/server/db/database.ts` — SQLite persisten (WAL mode, backup, retention cleanup).
- `src/server/media/` — Proteksi SSRF (`security.ts`), downloader TikTok modular (`tiktokProvider.ts`), engine Sharp & FFmpeg (`mediaProcessor.ts`).
- `src/server/bot/` — Manajemen koneksi & pairing code (`connectionManager.ts`), adapter sound sticker (`soundStickerAdapter.ts`), handler pesan (`messageHandler.ts`), dan handler perintah (`commandHandler.ts`).
- `src/server/services/` — Multi-admin RBAC (`adminService.ts`), analitik pengguna (`userService.ts`), session reply (`sessionService.ts`), broadcast queue (`broadcastService.ts`), bug report (`bugReportService.ts`), konfigurasi bot (`configService.ts`).
- `src/server/routes/` — Autentikasi dashboard (`auth.ts`) dan REST API terproteksi (`api.ts`).
- `src/components/` — Dashboard administrator React + TypeScript + Tailwind CSS (dark mode).
- `tests/core.test.ts` — Unit test & integration test (termasuk konversi nyata Sharp & FFmpeg).

---

## Menjalankan Secara Lokal

1. Salin `.env.example` menjadi `.env` dan sesuaikan variabel yang diperlukan:
   ```bash
   cp .env.example .env
   ```
2. Pasang dependency dan jalankan pengujian:
   ```bash
   npm install
   npm test
   ```
3. Jalankan mode development:
   ```bash
   npm run dev
   ```
4. Buka `http://localhost:3000`. Jika `DASHBOARD_PASSWORD` belum diisi di `.env`, dashboard akan menampilkan formulir setup administrator pertama kali.

---

## Panduan Deployment ke Railway

1. **Buat Proyek Baru di Railway** dan hubungkan repositori GitHub proyek ini.
2. **Tambahkan Railway Volume (Wajib untuk Persistensi)**:
   - Masuk ke tab **Volumes** pada service Railway.
   - Tambahkan volume dengan **Mount Path**: `/app/data`.
   - Volume ini menyimpan `creds.json`/kunci WhatsApp (`/app/data/auth`), database SQLite (`/app/data/bot.db`), backup, dan preview stiker agar tidak hilang saat restart/redeploy.
3. **Atur Environment Variables di Railway**:
   - `PORT=3000` (atau biarkan Railway menyuntikkan `PORT` otomatis)
   - `NODE_ENV=production`
   - `WA_PHONE_NUMBER=628xxxxxxxxxx` (nomor WhatsApp bot format internasional tanpa `+`)
   - `OWNER_JID=628xxxxxxxxxx@s.whatsapp.net` (nomor Owner / Super Admin)
   - `DASHBOARD_USERNAME=admin`
   - `DASHBOARD_PASSWORD=password_kuat_anda`
   - `DATA_DIR=/app/data`
   - `AUTH_DIR=/app/data/auth`
   - `TEMP_DIR=/tmp/sticker-bot`
   - `SOUND_STICKERS_ENABLED=false` (ubah ke `true` hanya untuk menguji adapter eksperimental)
4. **Deploy**: Railway otomatis membaca `Dockerfile` dan `railway.toml`, menginstal FFmpeg + Node.js 22 LTS, melakukan `npm run build`, dan mengecek `GET /health`.
5. **Pairing WhatsApp**:
   - Setelah deploy berjalan, buka **Railway Logs** atau login ke **Web Dashboard** → panel **Overview & Pairing**.
   - Ambil **Pairing Code** 8 karakter.
   - Di ponsel WhatsApp bot: buka **Perangkat Tertaut** → **Tautkan Perangkat** → **Tautkan dengan nomor telepon** → masukkan kode pairing.
   - Status pada dashboard akan berubah menjadi **Connected**.
