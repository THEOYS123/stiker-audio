# STICKER SOUND BOT v1.2.0

**Advanced WhatsApp Sound Sticker Maker & Management System** — Sistem bot WhatsApp otomatis untuk pembuatan **Static Sticker**, **Animated Sticker**, dan **Native WhatsApp Sound Sticker** (Field `134` / `StickerMessage` Field `24/25/26`) dari video, gambar, audio/voice note, serta URL multi-platform, dilengkapi Media Confirmation System, Session Manager persisten SQLite, Dashboard Administrasi, Multi-Admin RBAC, Analitik Pengguna, Broadcast, Bug Report, dan Railway Deployment.

---

## Pembaruan Utama v1.2.0

- **Media Confirmation System**: Setiap media masuk disimpan sementara di SQLite session (`AWAITING_MEDIA_CHOICE`) agar pengguna memilih output terlebih dahulu:
  - Video: `1` Animated Sticker, `2` Sound Sticker (audio asli), `3` Sound Sticker + Audio Baru, atau `batal`.
  - Gambar: `1` Static Sticker, `2` Sound Sticker + Audio, atau `batal`.
- **Perbaikan Total Audio Replacement (`AWAITING_AUDIO`)**: Memilih opsi `3` memisahkan audio asli video (`-an`) dan menerima audio pengganti melalui reply ke pesan media asli, reply ke pesan prompt, maupun upload audio langsung jika hanya 1 sesi `AWAITING_AUDIO` aktif. Tidak pernah jatuh ke fallback `NO_PENDING_MEDIA_AUDIO_REPLY` selama sesi menunggu audio masih aktif.
- **Persistent Smart Session Manager**: Disimpan di SQLite (`media_sessions`), tahan restart/redeploy, mendukung pemulihan sesi saat startup (`recoverSessionsOnStartup`), dan TTL dapat diatur (default `900s` / 15 menit).
- **Perintah Tanpa Prefix & Berprefix**: Mendukung perintah tanpa awalan maupun dengan `!` atau `.` (`menu`, `start`, `potong`, `crop`, `kualitas`, `progress`, `riwayat`, `ulangi`, `batal`, `bug`, dll.) dengan pencocokan di awal pesan agar tidak salah pemicu di tengah kalimat.
- **Kustomisasi Media & Retry**: Pemangkasan durasi (`potong 00:01-00:05`), mode crop (`FIT`, `FILL`, `CENTER`), preset kualitas (`SMALL`, `BALANCED`, `HIGH`), validasi audio FFprobe, status progres yang diedit di pesan yang sama, dan perintah `ulangi` untuk mencoba ulang job gagal.
- **Modular Multi-Platform Provider Architecture**: Provider terstruktur (`tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`) dengan kemampuan jujur (`SUPPORTED`, `METADATA_ONLY`, `UNSUPPORTED`) tanpa bypass palsu, serta kontrol on/off per provider dari dashboard.
- **Native Sound Sticker Engine Telemetry & Self-Test**: Pengiriman **1 pesan Native Sound Sticker** (Baileys `7.0.0` + `scripts/patch-baileys.mjs` untuk protobuf Field `134` & `StickerMessage` `24/25/26`), mode strict native tanpa fallback diam-diam, serta endpoint self-test dan pencatatan telemetri sukses/gagal.

---

## Arsitektur & Kompatibilitas Teknis

- **Runtime**: Node.js 22 LTS (`v22.x`)
- **WhatsApp Library**: `@whiskeysockets/baileys` (`7.0.0`) dengan patch idempoten `scripts/patch-baileys.mjs` (otomatis berjalan pada `postinstall`, `dev`, `build`, dan `test`).
  - **Pairing Code**: Prioritas utama saat perangkat belum tertaut.
  - **QR Fallback**: Tersedia di dashboard dan event koneksi.
  - **Persistent Auth**: Disimpan di `AUTH_DIR` (`/app/data/auth` pada Railway Volume).
- **Media Engine**:
  - **FFmpeg (`libwebp_anim` + `libopus`) + FFprobe**: Animated WebP 512×512 tanpa audio stream, konversi audio 1-pass / 2-pass WAV → OGG/Opus (`audio/ogg; codecs=opus`), deteksi stream audio, dan trim presisi.
  - **Sharp**: Gambar statis WebP 512×512 + injeksi metadata EXIF stiker WhatsApp.
- **Database**: SQLite (`better-sqlite3`, WAL mode) di `DATA_DIR/bot.db` dengan tabel `users`, `admins`, `sticker_jobs`, `media_jobs`, `media_sessions`, `provider_status`, `sticker_user_settings`, `native_engine_telemetry`, `bug_reports`, `broadcasts`, `bot_config`, `audit_logs`, dan `dashboard_auth`.

---

## Struktur Proyek

- `server.ts` — Entrypoint tunggal (Express HTTP server + Vite/static dashboard + Baileys bot + recovery sesi startup).
- `scripts/patch-baileys.mjs` — Patch protobuf & relay Baileys `7.0.0` untuk Field `134` / `StickerMessage` `24/25/26`.
- `src/server/config.ts` — Konfigurasi environment & path Railway Volume.
- `src/server/db/database.ts` — Skema SQLite WAL, migrasi kolom idempoten, backup, & retention cleanup.
- `src/services/soundSticker/` — Compatibility verifier, protobuf builder/decoder, encoder, validator, sender, dan service telemetri.
- `src/services/providers/` — Modular multi-platform provider registry (`tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`).
- `src/server/media/` — Proteksi SSRF (`security.ts`), bridge URL downloader (`tiktokProvider.ts`), & processor Sharp/FFmpeg (`mediaProcessor.ts`).
- `src/server/bot/` — Pairing & connection manager (`connectionManager.ts`), command parser (`commandParser.ts`), command handler (`commandHandler.ts`), & message handler (`messageHandler.ts`).
- `src/server/services/` — Persistent session manager (`sessionService.ts`), multi-admin RBAC (`adminService.ts`), user/job analytics (`userService.ts`), broadcast (`broadcastService.ts`), bug report (`bugReportService.ts`), & konfigurasi (`configService.ts`).
- `src/server/routes/` — Auth dashboard (`auth.ts`) & REST API (`api.ts`).
- `src/components/` — Dashboard administrator React + TypeScript + Tailwind CSS (Overview, Sessions & Providers, Users & Analytics, Admins & RBAC, Broadcast, Bug Reports, Settings).
- `tests/` — Suite pengujian terisolasi (`tests/core.test.ts` & `tests/v1_2_regressions.test.ts`).

---

## Menjalankan Secara Lokal

1. Salin `.env.example` menjadi `.env`:
   ```bash
   cp .env.example .env
   ```
2. Pasang dependency & patch Baileys:
   ```bash
   npm install
   ```
3. Jalankan seluruh suite pengujian:
   ```bash
   npm test
   ```
4. Jalankan mode development:
   ```bash
   npm run dev
   ```
5. Buka `http://localhost:3000`. Jika `DASHBOARD_PASSWORD` belum diisi, ikuti form setup administrator pertama kali di dashboard.

---

## Panduan Deployment ke Railway

1. Hubungkan repositori ke proyek **Railway**.
2. **Tambahkan Railway Volume (Wajib untuk Persistensi)**:
   - Mount Path: `/app/data`
   - Menyimpan kredensial WhatsApp (`/app/data/auth`), database SQLite (`/app/data/bot.db`), backup, dan cache retry sementara.
3. **Atur Environment Variables**:
   - `PORT=3000`
   - `NODE_ENV=production`
   - `WA_PHONE_NUMBER=628xxxxxxxxxx` (format internasional tanpa `+`)
   - `OWNER_JID=628xxxxxxxxxx@s.whatsapp.net`
   - `DASHBOARD_USERNAME=admin`
   - `DASHBOARD_PASSWORD=password_kuat_anda`
   - `DATA_DIR=/app/data`
   - `AUTH_DIR=/app/data/auth`
   - `TEMP_DIR=/tmp/sticker-bot`
   - `SESSION_TTL_SECONDS=900`
   - `MEDIA_CONFIRMATION_ENABLED=true`
   - `SOUND_STICKERS_ENABLED=true`
   - `SOUND_STICKER_ALLOW_FALLBACK=false`
   - `MAX_CONCURRENT_JOBS_PER_USER=2`
   - `COOLDOWN_SECONDS=3`
   - `MAX_QUEUE_SIZE=20`
4. **Deploy & Pairing**:
   - Railway menjalankan `Dockerfile` & `railway.toml` (`npm run build`, `npm start`, healthcheck `GET /health`).
   - Buka Dashboard → **Overview & Pairing** untuk mengambil **Pairing Code** 8 karakter atau scan QR fallback.
