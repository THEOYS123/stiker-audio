# STICKER SOUND BOT v1.2.5

**Advanced WhatsApp Sound Sticker Maker & Management System** — Sistem bot WhatsApp otomatis untuk pembuatan **Static Sticker**, **Animated Sticker**, dan **Native WhatsApp Sound Sticker** (Field `134` / `StickerMessage` Field `24/25/26`) dari video, gambar, audio/voice note, serta URL multi-platform, dilengkapi Media Confirmation System, Session Manager persisten SQLite, Admin Identity PN+LID Resolver, Smart Baileys Update & WA Compatibility Manager, Smart Health Monitor, Bahasa Indonesia Santai Natural, Dashboard Administrasi, Multi-Admin RBAC, Analitik Pengguna, Broadcast, Bug Report, dan Railway Deployment.

---

## Pembaruan Utama v1.2.5

- **Perbaikan Total Autentikasi Admin (PN + LID)**: Resolusi identitas pengirim terpadu (`@s.whatsapp.net`, `@lid`, `participantAlt`/`remoteJidAlt`, `signalRepository.lidMapping`, dan tabel SQLite `pn_lid_mappings`) sehingga admin yang ditambahkan lewat `addadmin` selalu dikenali di DM maupun grup. Dilengkapi perintah diagnostik aman `!admincheck` khusus Owner.
- **Smart Baileys Auto Update & WA Web Auto Compatibility**: Rantai fallback versi WA Web 4-tier (`fetchLatestWaWebVersion` → `fetchLatestBaileysVersion` → `last_known_working` → default maintainer), deteksi protocol mismatch (`405`/`426`/outdated), rollback non-destruktif tanpa menyentuh `data/auth/` atau data SQLite, GitHub Actions workflow `.github/workflows/baileys-update-check.yml`, serta perintah Owner `!updatecheck`, `!updatehistory`, dan `!updatehealth`.
- **Natural Gen Z Indonesian Conversation Engine**: Bahasa respons lebih santai, luwes, dan manusiawi (*aku/kamu/sip/oke/mantap*), pembatasan emoji (`<= 2` di mode `low`), jawaban jujur saat ditanya apakah ini bot/manusia, nada serius untuk error/keamanan/admin, dan pengaturan kepribadian di Dashboard Settings.
- **Startinfo Auto Activation**: Pengguna baru otomatis aktif menerima info update (`announcement_opt_in = 1`) dengan catatan *stopinfo* di pesan selamat datang pertama; migrasi database mengisi baris `NULL` lama menjadi `1` sambil menghormati opt-out `0` yang sudah ada.
- **Smart Health Monitoring & Bounded Queue**: Perintah `health` untuk mengecek WhatsApp runtime, antrean worker FFmpeg (`MAX_FFMPEG_WORKERS`), kesiapan media engine & disk, integritas SQLite (`PRAGMA quick_check`), alert Owner otomatis, serta guard duplikasi pesan & hash media SHA-256.
- **Dashboard Updates & Health**: Tab baru **Updates & Health** untuk memeriksa update Baileys, status kompatibilitas WA Web, diagnostik PN/LID admin, riwayat update, dan rollback aman.

---

## Fitur Inti v1.2.x yang Dipertahankan

- **Media Confirmation System**: Setiap video/gambar masuk ke sesi `AWAITING_MEDIA_CHOICE` (Video: `1` Animated, `2` Sound Sticker, `3` Sound Sticker + Audio Baru; Gambar: `1` Static, `2` Sound Sticker + Audio).
- **Audio Replacement (`AWAITING_AUDIO`)**: Opsi `3` memisahkan audio asli (`-an`) dan menerima audio pengganti via reply pesan media asli, reply prompt, atau upload langsung.
- **Persistent Smart Session Manager**: Disimpan di SQLite (`media_sessions`), tahan restart/redeploy (`SESSION_TTL_SECONDS=900`).
- **Perintah Tanpa Prefix & Berprefix**: Mendukung tanpa awalan maupun `!` / `.` (`menu`, `start`, `potong`, `crop`, `kualitas`, `progress`, `riwayat`, `ulangi`, `batal`, `health`, `bug`, `startinfo`, `stopinfo`, dll.).
- **Modular Multi-Platform Provider Architecture**: Provider terstruktur (`tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`) beserta kontrol on/off dari dashboard.
- **Native Sound Sticker Engine**: Pengiriman 1 pesan Native Sound Sticker (Baileys `7.0.0` + `scripts/patch-baileys.mjs` untuk Field `134` & `StickerMessage` `24/25/26`).

---

## Arsitektur & Kompatibilitas Teknis

- **Runtime**: Node.js 22 LTS (`v22.x`)
- **WhatsApp Library**: `@whiskeysockets/baileys` (`7.0.0`) dengan patch idempoten `scripts/patch-baileys.mjs` (otomatis berjalan pada `postinstall`, `dev`, `build`, dan `test`).
  - **Pairing Code**: Prioritas utama saat perangkat belum tertaut.
  - **QR Fallback**: Tersedia di dashboard dan event koneksi.
  - **Persistent Auth**: Disimpan di `AUTH_DIR` (`/app/data/auth` pada Railway Volume).
- **Media Engine**:
  - **FFmpeg (`libwebp_anim` + `libopus`) + FFprobe**: Animated WebP 512×512 tanpa audio stream, konversi audio OGG/Opus (`audio/ogg; codecs=opus`), deteksi stream audio, dan trim presisi.
  - **Sharp**: Gambar statis WebP 512×512 + injeksi metadata EXIF stiker WhatsApp.
- **Database**: SQLite (`better-sqlite3`, WAL mode) di `DATA_DIR/bot.db` termasuk tabel `pn_lid_mappings`, `update_history`, `system_update_state`, `health_alerts`, `users`, `admins`, `sticker_jobs`, `media_sessions`, `provider_status`, `native_engine_telemetry`, `bug_reports`, `broadcasts`, `bot_config`, `audit_logs`, dan `dashboard_auth`.

---

## Struktur Proyek

- `server.ts` — Entrypoint tunggal (Express HTTP server + Vite/static dashboard + Baileys bot + recovery sesi & jadwal update/health).
- `scripts/patch-baileys.mjs` — Patch protobuf & relay Baileys `7.0.0` untuk Field `134` / `StickerMessage` `24/25/26`.
- `src/services/update/` — Update checker, validator, compatibility manager, rollback manager, logger, dan orkestrator (`update.manager.ts`).
- `src/services/soundSticker/` — Compatibility verifier, protobuf builder/decoder, encoder, validator, sender, dan service telemetri.
- `src/services/providers/` — Modular multi-platform provider registry.
- `src/server/bot/` — Pairing & connection manager (`connectionManager.ts`), sender PN/LID resolver (`senderIdentity.ts`), engine bahasa (`conversation.ts`), parser (`commandParser.ts`), command handler (`commandHandler.ts`), & message handler (`messageHandler.ts`).
- `src/server/services/` — Session manager, multi-admin RBAC (`adminService.ts`), user/job analytics, health monitor (`healthService.ts`), bounded job queue (`jobQueueService.ts`), broadcast, bug report, & konfigurasi.
- `src/components/` — Dashboard administrator React + TypeScript + Tailwind CSS (Overview, Sessions & Providers, Updates & Health, Users & Analytics, Admins & RBAC, Broadcast, Bug Reports, Settings).
- `tests/` — Suite pengujian terisolasi (`tests/core.test.ts`, `tests/v1_2_regressions.test.ts`, `tests/v1_2_5_regressions.test.ts`).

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
   - `PORT=3000`, `NODE_ENV=production`
   - `WA_PHONE_NUMBER=628xxxxxxxxxx`, `OWNER_JID=628xxxxxxxxxx@s.whatsapp.net`
   - `DASHBOARD_USERNAME=admin`, `DASHBOARD_PASSWORD=password_kuat_anda`
   - `DATA_DIR=/app/data`, `AUTH_DIR=/app/data/auth`, `TEMP_DIR=/tmp/sticker-bot`
   - `SESSION_TTL_SECONDS=900`, `MEDIA_CONFIRMATION_ENABLED=true`
   - `SOUND_STICKERS_ENABLED=true`, `SOUND_STICKER_ALLOW_FALLBACK=false`
   - `MAX_CONCURRENT_JOBS_PER_USER=2`, `MAX_FFMPEG_WORKERS=2`, `COOLDOWN_SECONDS=3`, `MAX_QUEUE_SIZE=20`
   - `BOT_PERSONALITY=casual_id`, `BOT_EMOJI_LEVEL=low`, `BOT_RESPONSE_LENGTH=medium`
   - `BAILEYS_AUTO_UPDATE_MODE=auto_patch`, `BAILEYS_UPDATE_CHECK_INTERVAL_MINUTES=360`
   - `BAILEYS_ALLOW_MAJOR_AUTO_UPDATE=false`, `BAILEYS_AUTO_FALLBACK_WA_VERSION=true`
4. **Deploy & Pairing**:
   - Railway menjalankan `Dockerfile` & `railway.toml` (`npm run build`, `npm start`, healthcheck `GET /health`).
   - Buka Dashboard → **Overview & Pairing** untuk mengambil **Pairing Code** 8 karakter atau scan QR fallback.
