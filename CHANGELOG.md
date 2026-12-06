# Changelog

Semua perubahan penting pada proyek **STICKER SOUND BOT** didokumentasikan pada file ini.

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
