# STICKER SOUND BOT v1.2.8

**ULTIMATE SOUND STICKER STUDIO — Advanced WhatsApp Sound Sticker Maker & Management System** — Sistem bot WhatsApp otomatis untuk pembuatan **Static Sticker**, **Animated Sticker**, dan **Native WhatsApp Sound Sticker** (Field `134` / `StickerMessage` Field `24/25/26`) melalui **Image + Sound Studio** 6-tahap, Video 5-Mode Audio Handling, Smart Audio Editor, 5 Crop Modes (`AUTO`, `FIT`, `FILL`, `CENTER`, `CIRCULAR`), Batch Mode, Sound Favorites, dan URL Multi-Platform (9 provider), dilengkapi Studio Monitor Dashboard, Multi-Admin PN+LID RBAC, Smart Baileys Auto Update, Smart Health Monitor, Analitik Pengguna, Broadcast, Bug Report, dan Railway Deployment.

---

## Pembaruan Utama v1.2.8

- **Image + Sound Studio (`studio`) — 6-Step State Machine**:
  1. Terima gambar lalu pilih `1. Stiker biasa` | `2. Stiker + Sound` | `3. Batal`.
  2. Pilih sumber audio: `1. File audio` | `2. Voice note` | `3. Video (ekstrak audio)` | `4. Link TikTok` | `5. Link Instagram` | `6. Link YouTube` | `7. Link media lainnya` | `8. Batal` (atau pilih suara tersimpan via `fav <no/nama>`).
  3. Terima audio/VN, ekstrak audio dari video, atau ekstrak audio dari URL tanpa mengirim audio sebagai pesan chat terpisah.
  4. **Smart Audio Editor (`audioedit`)**: `trim <start> <end>`, `volume <20-300>`, `loop on|off`, `normalize on|off`, `fade <sec>`, `reset`, serta `potong`, `crop`, `kualitas`.
  5. **Studio Preview**: Kirim ringkasan konfigurasi + preview WebP + preview OGG/Opus sebelum render final (`1. Lanjutkan` / `lanjut`, `2. Ubah audio`, `3. Ubah gambar`, `4. Batalkan` / `batal`).
  6. Eksekusi `NativeSoundStickerEngine` (1 pesan Native Field-134 + Field-26).
- **Video + Sound 5-Mode Menu**:
  - `1` Animated Sticker (tanpa suara)
  - `2` Sound Sticker (audio asli)
  - `3` Sound Sticker + Ganti Audio (audio asli dibuang total via `-an`)
  - `4` Sound Sticker + Loop Audio Asli (`loop_original`)
  - `5` Sound Sticker + Mix Audio (`mix` audio asli + audio overlay via FFmpeg `amix`)
- **5 Mode Crop Sharp/FFmpeg**: `AUTO` (smart crop konten), `FIT`, `FILL`, `CENTER`, dan `CIRCULAR` (potongan lingkaran transparan 512×512).
- **Batch Sticker Mode & Sound Favorites**: `batch` / `selesai` untuk mengolah banyak gambar sekaligus, serta `soundfav <nama>`, `soundlist`, `fav <no/nama>`, dan `sounddelete <no/nama>`.
- **9 Modular Multi-Platform URL Providers**: `tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`, `reddit`, dan `generic`.
- **Dashboard `Studio Monitor` Tab & Admin Studio Controls**: Pantau metrik Studio, toggle Studio (`!studiotoggle` / `POST /api/studio/toggle`), detail studio (`!studioinfo`), toggle provider (`!toggleprovider <nama> on|off`), dan status penyimpanan (`/app/data`, previews, favorites, retry media, temp) via `!storageinfo` & `GET /api/studio/monitor`.

---

## Fitur Inti yang Dipertahankan

- **Media Confirmation System & Persistent Session Manager**: Sesi `AWAITING_MEDIA_CHOICE`, `AWAITING_AUDIO`, `AWAITING_MIX_AUDIO`, `STUDIO_*`, dan `BATCH_COLLECTING` disimpan di SQLite (`media_sessions`, `SESSION_TTL_SECONDS=900`).
- **Native Sound Sticker Engine**: Pengiriman 1 pesan Native Sound Sticker (Baileys `7.0.0` + `scripts/patch-baileys.mjs` untuk Field `134` & `StickerMessage` `24/25/26`), strict no-fallback.
- **Multi-Admin RBAC (PN + LID)**: Resolusi `@s.whatsapp.net` & `@lid` (`senderIdentity.ts`, `pn_lid_mappings`) dengan kontrol akses granular dan perintah `!admincheck`.
- **Smart Baileys Update & Health Monitor**: Fallback versi WA Web 4-tier, rollback aman non-destruktif, antrean worker FFmpeg terikat (`MAX_FFMPEG_WORKERS`), dan perintah `health`.

---

## Arsitektur & Kompatibilitas Teknis

- **Runtime**: Node.js 22 LTS (`v22.x`)
- **WhatsApp Library**: `@whiskeysockets/baileys` (`7.0.0`) + `scripts/patch-baileys.mjs` (Pairing Code prioritas utama, QR Code fallback, persistent auth di `AUTH_DIR`).
- **Media Engine**: FFmpeg (`libwebp_anim`, `libopus`, `amix`, `loudnorm`, `afade`, `aloop`) + FFprobe + Sharp.
- **Database**: SQLite (`better-sqlite3`, WAL mode) di `DATA_DIR/bot.db` termasuk tabel `sound_favorites`, `pn_lid_mappings`, `update_history`, `system_update_state`, `health_alerts`, `users`, `admins`, `sticker_jobs`, `media_sessions`, `provider_status`, `native_engine_telemetry`, `bug_reports`, `broadcasts`, `bot_config`, `audit_logs`, dan `dashboard_auth`.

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

1. Hubungkan repositori ke proyek **Railway** dan tambahkan **Railway Volume** pada `/app/data`.
2. Atur environment variables (`PORT=3000`, `WA_PHONE_NUMBER`, `OWNER_JID`, `DASHBOARD_PASSWORD`, `DATA_DIR=/app/data`, `AUTH_DIR=/app/data/auth`, `STUDIO_ENABLED=true`, `DEFAULT_AUDIO_VOLUME=100`, `MAX_FAVORITES_PER_USER=15`, `MAX_BATCH_ITEMS=8`, dst. sesuai `.env.example`).
3. Railway menjalankan `Dockerfile` & `railway.toml` (`npm run build`, `npm start`, healthcheck `GET /health`).
4. Buka Dashboard → **Overview & Pairing** untuk mengambil **Pairing Code** 8 karakter atau scan QR fallback.
