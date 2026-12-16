# Changelog

Semua perubahan penting pada proyek **STICKER SOUND BOT** didokumentasikan pada file ini.

## [1.2.8] - 2026-12-16

### Added
- **Image + Sound Studio (`studio`) — 6-Step State Machine**: Alur interaktif `STUDIO_IMAGE_CHOICE` → `STUDIO_SOURCE_CHOICE` (8 sumber termasuk audio, voice note, video extraction, TikTok, Instagram, YouTube, media URL lainnya, atau `fav <no/nama>`) → `STUDIO_AWAITING_MEDIA` → `STUDIO_AUDIO_EDIT` → `STUDIO_PREVIEW` (ringkasan + preview WebP + preview OGG/Opus) → render Native Sound Sticker Field-134 + Field-26 tunggal.
- **Smart Audio Editor (`audioedit`)**: Pengaturan `trim <start> <end>`, `volume <20-300>`, `loop on|off`, `normalize on|off`, `fade <sec>`, dan `reset` berbasis FFmpeg (`loudnorm`, `afade`, `aloop`, `volume`).
- **Video + Sound 5-Mode Menu**: Menambahkan opsi `4. Sound Sticker + Loop Audio Asli` (`loop_original`) dan `5. Sound Sticker + Mix Audio` (`mix` audio asli + audio overlay via FFmpeg `amix`), sambil mempertahankan isolasi ketat `-an` pada opsi `3`.
- **5 Crop Modes (`AUTO | FIT | FILL | CENTER | CIRCULAR`)**: Mode pemotongan gambar & video Sharp/FFmpeg termasuk `AUTO` smart crop dan `CIRCULAR` mask lingkaran transparan 512×512.
- **Batch Sticker Mode & Sound Favorites**: Perintah `batch` / `selesai` untuk antrean gambar massal serta `soundfav <nama>`, `soundlist`, `fav <no/nama>`, dan `sounddelete <no/nama>` tersimpan per pengguna di tabel `sound_favorites` dan direktori `DATA_DIR/favorites`.
- **Reddit & Generic Providers**: Registry multi-platform kini mendukung 9 provider (`tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`, `reddit`, `generic`).
- **Dashboard Studio Monitor & Admin Studio Commands**: Tab baru *Studio Monitor*, endpoint `GET /api/studio/monitor` & `POST /api/studio/toggle`, serta perintah admin `!studiotoggle`, `!studioinfo`, `!toggleprovider`, dan `!storageinfo`.

## [1.2.5] - 2026-12-11

### Fixed
- **Admin Authentication (PN + LID)**: Memperbaiki kegagalan deteksi admin saat pengguna yang sudah ditambahkan via `addadmin` menjalankan `!admin` dari chat `@lid`, grup `participantAlt`/`remoteJidAlt`, atau nomor ter-format lain. Ditambahkan `senderIdentity.ts`, tabel SQLite `pn_lid_mappings`, sinkronisasi `lidMapping` (`getPNForLID`/`getLIDForPN`), fungsi terpadu `checkAdminPermission`, serta perintah diagnostik Owner `!admincheck`.
- **Broadcast Recipient Resolution**: Memperbaiki filter penerima broadcast agar tetap menjangkau akun berbasis LID yang kolom `phone`-nya kosong (`COALESCE(NULLIF(phone, ''), jid)`).

### Added
- **Smart Baileys Auto Update & WA Web Compatibility Manager**: Sistem pengecekan update berkala (`src/services/update/*`) dengan kebijakan versi semver (`PATCH` auto, `MINOR` gated, `MAJOR` manual approval), GitHub Actions workflow `.github/workflows/baileys-update-check.yml`, fallback versi WA Web 4-tier (`fetchLatestWaWebVersion` → `fetchLatestBaileysVersion` → `last_known_working` → default maintainer), deteksi protocol mismatch (`405`/`426`/outdated), serta rollback aman tanpa menghapus kredensial `data/auth/` atau data SQLite.
- **Natural Gen Z Indonesian Conversation Engine (`conversation.ts`)**: Bahasa bot yang lebih santai, luwes, dan bervariasi (*aku/kamu/sip/oke/mantap*), batas maksimal 2 emoji (`emojiLevel`), respon jujur saat ditanya identitas bot (*bot atau manusia?*), nada serius untuk error/admin/keamanan, serta konfigurasi kepribadian dari Dashboard maupun `.env`.
- **Auto Startinfo Activation**: Pengguna baru otomatis mendapat `announcement_opt_in = 1` beserta pemberitahuan pertama untuk mengetik `stopinfo`, plus migrasi SQLite idempoten untuk baris `NULL` lama tanpa mengubah pengguna yang sudah eksplisit `0` (`stopinfo`).
- **Smart Health Monitoring (`healthService.ts`)**: Pemantauan WhatsApp runtime, antrean job, FFmpeg/FFprobe/Sharp/libopus, temp files, ruang disk, integritas SQLite (`PRAGMA quick_check(1)`), backup terbaru, alert Owner terdeduplikasi, dan perintah `health` / `!updatehealth`.
- **Bounded Job Queue & Duplicate Prevention (`jobQueueService.ts`)**: Pembatasan worker FFmpeg paralel (`MAX_FFMPEG_WORKERS`) serta pencegahan duplikasi stanza ID pesan masuk dan hash media SHA-256.
- **Dashboard Updates & Health Tab**: Panel baru *Updates & Health* beserta kontrol Conversation & Baileys Update di *Settings* dan indikator PN/LID di *Admins & RBAC*.

## [1.2.0] - 2026-12-06

### Added
- **Media Confirmation System**: Setiap input video maupun gambar kini masuk ke sesi konfirmasi (`AWAITING_MEDIA_CHOICE`) agar pengguna memilih tipe stiker sebelum pemrosesan dimulai.
- **Persistent SQLite Smart Session Manager**: Tabel `media_sessions` menyimpan state machine (`MEDIA_RECEIVED`, `AWAITING_MEDIA_CHOICE`, `AWAITING_AUDIO`, `AWAITING_FINAL_CONFIRMATION`, `QUEUED`, `PROCESSING`, `UPLOADING`, `SENDING`, `COMPLETED`, `FAILED`, `CANCELLED`, `EXPIRED`) dan tetap bertahan saat server restart/redeploy.
- **Audio Replacement Flow (`AWAITING_AUDIO`)**: Opsi `3` pada video memisahkan audio asli (`-an`) dan menunggu audio pengganti via reply pesan media asli, reply pesan prompt bot, atau unggahan audio langsung jika hanya ada satu sesi aktif; menangani kasus ambigu multi-sesi dengan aman.
- **No-Prefix & Prefixed Command Parser**: Mendukung perintah tanpa prefix maupun awalan `!` / `.` di awal pesan (`menu`, `start`, `potong`, `crop`, `kualitas`, `progress`, `riwayat`, `ulangi`, `batal`, `bug`, dll.) dengan proteksi RBAC ketat untuk perintah admin.
- **Media Customization & Retry**: Pemangkasan video (`potong`), mode crop (`FIT`, `FILL`, `CENTER`), preset kualitas (`SMALL`, `BALANCED`, `HIGH`), validasi audio FFprobe, pesan progres yang dapat diedit, serta penyimpanan media gagal sementara untuk perintah `ulangi`.
- **Modular Multi-Platform Provider Registry**: Arsitektur provider terpisah (`tiktok`, `direct-media`, `youtube`, `instagram`, `facebook`, `twitter`, `pinterest`) beserta status kemampuan jujur (`SUPPORTED`, `METADATA_ONLY`, `UNSUPPORTED`) di tabel `provider_status`.
- **Dashboard v1.2.0 ("Sessions & Providers")**: Tab operasi baru untuk memantau sesi aktif, mengelola provider URL, mencari/memfilter/membatalkan job, memantau telemetri Native Sound Sticker, menjalankan self-test engine, dan mengatur limit antrean/konfigurasi media confirmation.

### Changed
- Default `SESSION_TTL_SECONDS` ditingkatkan menjadi `900` detik (15 menit).
- Migrasi SQLite non-destruktif (`ALTER TABLE` idempoten + backup pra-upgrade) menjaga seluruh data pengguna, admin, histori job, dan sesi autentikasi `data/auth/` tetap aman.

## [1.1.0] - 2026-12-01

### Added
- **Native WhatsApp Sound Sticker Engine**: Patch Baileys `7.0.0` (`scripts/patch-baileys.mjs`) untuk dukungan protobuf Field `134` (`soundStickerMessage`) dan `StickerMessage` Field `24/25/26` (`embedded audioMessage`) sehingga video dan gambar+audio dikirim sebagai satu pesan native Sound Sticker.
- **Perbaikan Penanganan Stream Error 515**: Downgrade noise log restart Baileys `515` dan pemulihan socket bersih.

## [1.0.0] - 2026-11-28

### Added
- Rilis awal STICKER SOUND BOT dengan Baileys `7.0.0`, pairing code + QR fallback, pengolah media FFmpeg/Sharp, Multi-Admin RBAC, User Analytics, Broadcast Queue, Bug Report, Custom Welcome Message, Web Dashboard, dan Railway Volume Deployment.
