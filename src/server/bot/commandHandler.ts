import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { probeMediaCapabilities } from '../media/mediaProcessor';
import {
  addAdminWithSocketResolution,
  checkAdminPermission,
  findAdminByIdentity,
  getAdminAccessDiagnostics,
  isValidPermission,
  listAdmins,
  normalizePhone,
  recordAuditLog,
  removeAdmin,
  setAdminPermissions,
} from '../services/adminService';
import {
  cancelBroadcast,
  createDraftBroadcast,
  listBroadcasts,
} from '../services/broadcastService';
import {
  createBugReport,
  getBugReportById,
  getBugStats,
  listBugReports,
  updateBugReport,
} from '../services/bugReportService';
import { getBotConfig, renderTemplatePlaceholders, resetWelcomeMessage, updateBotConfig } from '../services/configService';
import { sessionManager } from '../services/sessionService';
import {
  getRetryableFailedJobForUser,
  getStickerUserSettings,
  getUserByIdentifier,
  getUserStatistics,
  listStickerJobs,
  listUsers,
  setAnnouncementOptIn,
  updateStickerUserSettings,
} from '../services/userService';
import { ALL_PERMISSIONS, type Permission, type UserRecord } from '../../shared/types';
import { whatsappManager } from './connectionManager';
import { getSoundStickerCompatibility } from '../../services/soundSticker/soundSticker.service';
import { formatCompactHealthSummary, getSystemHealthSnapshot } from '../services/healthService';
import { getUpdateCenterData, runUpdateCheck } from '../../services/update/update.manager';
import { listUpdateHistory } from '../../services/update/update.logger';
import { formatStartInfoReply } from './conversation';
import type { SenderIdentity } from './senderIdentity';
import { parseBotCommand, parseCropArg, parseQualityArg, parseTrimRange } from './commandParser';

async function reply(sock: WASocket, chatJid: string, text: string, quoted?: WAMessage): Promise<WAMessage | undefined> {
  return sock.sendMessage(chatJid, { text }, { quoted });
}

export type RetryJobRunner = (params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
}) => Promise<boolean>;

export async function handleBotCommand(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  senderIdentity?: SenderIdentity;
  user: UserRecord;
  rawText: string;
  onRetryJob?: RetryJobRunner;
}): Promise<boolean> {
  const { sock, msg, chatJid, senderJid, senderIdentity, user, rawText, onRetryJob } = params;
  const identityArg: SenderIdentity | string = senderIdentity || senderJid;
  const authResult = checkAdminPermission(identityArg);
  const isVerifiedAdmin = authResult.allowed;
  const parsed = parseBotCommand(rawText, { allowUnprefixedAdmin: isVerifiedAdmin });
  if (!parsed) return false;

  const { command: cmd, argsText } = parsed;
  const cfg = getBotConfig();
  const isEn = cfg.language === 'en';

  switch (cmd) {
    case 'start': {
      const welcome = renderTemplatePlaceholders(cfg.welcomeMessage, {
        pushName: user.pushName,
        phone: user.phone,
        botName: cfg.botName,
        version: appConfig.appVersion,
      });
      await reply(sock, chatJid, welcome, msg);
      return true;
    }

    case 'menu': {
      const text = isEn
        ? `*${cfg.botName}* (v${appConfig.appVersion})\n\nSend a video, image, or supported link to start — I will show you the options before processing!\n\n*STICKER MAKER*\n• stiker — Guide for static & animated stickers\n• sound — Guide for Native Sound Stickers\n\n*CUSTOMIZATION*\n• potong <start-end> — Trim video duration (e.g. potong 00:02-00:05)\n• crop <fit|fill|center> — Set sticker framing\n• kualitas <small|balanced|high> — Set quality preset\n\n*PROCESS MANAGEMENT*\n• progress — Check active session status\n• riwayat — View your last 5 sticker jobs\n• ulangi — Retry your last failed job\n• batal — Cancel active process\n\n*INFORMATION*\n• status — Bot & media engine status\n• info — About this bot\n• help — Full command guide\n\n*SUPPORT*\n• bug — Report an issue\n• myreports — View your bug reports\n\n*PREFERENCE*\n• startinfo — Enable announcements\n• stopinfo — Disable announcements\n\n_${cfg.footer}_`
        : `*${cfg.botName}* (v${appConfig.appVersion})\n\nCukup kirim video, gambar, atau link yang didukung — nanti aku tampilkan pilihannya sebelum diproses!\n\n*STICKER MAKER*\n• stiker — Panduan membuat stiker\n• sound — Panduan membuat sound sticker\n\n*CUSTOMIZATION*\n• potong <awal-akhir> — Potong durasi video (contoh: potong 00:02-00:05)\n• crop <fit|fill|center> — Atur pemotongan frame stiker\n• kualitas <small|balanced|high> — Atur preset kualitas stiker\n\n*PROCESS MANAGEMENT*\n• progress — Cek status proses aktifmu\n• riwayat — Lihat 5 riwayat stiker terakhirmu\n• ulangi — Ulangi proses terakhir yang gagal\n• batal — Batalkan proses yang sedang berjalan\n\n*INFORMATION*\n• status — Status bot & media engine\n• info — Informasi tentang bot\n• help — Daftar lengkap perintah\n\n*SUPPORT*\n• bug — Laporkan kendala atau bug\n• myreports — Lihat status laporan bug kamu\n\n*PREFERENCE*\n• startinfo — Aktifkan pengumuman bot\n• stopinfo — Matikan pengumuman bot\n\n_${cfg.footer}_`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'stiker':
    case 'sticker': {
      const text =
        `*Panduan Membuat Stiker*\n\n` +
        `1. *Kirim Gambar/Foto*: Kamu bisa pilih *Static Sticker* atau *Sound Sticker*.\n` +
        `2. *Kirim Video*: Kamu bisa pilih *Animated Sticker*, *Sound Sticker* (suara asli), atau *Sound Sticker + Audio Baru* (maks ${cfg.maxStickerDuration} detik).\n` +
        `3. *Kirim Link Publik*: Saat ini mendukung link *TikTok* dan *Direct Video/Image URL*.\n\n` +
        `Tips: Gunakan *potong 00:02-00:05*, *crop fill*, atau *kualitas high* sebelum memilih mode!`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'sound': {
      const compat = getSoundStickerCompatibility(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
      const modeNote =
        compat.activeMode === 'native_field_134'
          ? 'Mode Native Sound Sticker aktif (1 pesan stiker animasi + audio OGG/Opus tertanam).'
          : compat.activeMode === 'fallback_sticker_plus_audio'
            ? 'Mode fallback manual aktif (stiker + audio terpisah).'
            : compat.notes;
      const text =
        `*Panduan Membuat Sound Sticker*\n\n` +
        `• *Video Bersuara*: Kirim video lalu balas angka *2* untuk pakai suara asli video, atau balas *3* untuk mengganti suaranya dengan audio baru.\n` +
        `• *Video Tanpa Suara*: Kirim video lalu balas *3* untuk menambahkan audio baru.\n` +
        `• *Gambar + Audio*: Kirim gambar lalu balas *2*, setelah itu kirim audio atau voice note.\n` +
        `• *Link TikTok Publik*: Kirim link TikTok lalu pilih *Sound Sticker*.\n\n` +
        `_${modeNote}_`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'batal':
    case 'cancel': {
      const cleared = sessionManager.clear(senderJid, chatJid);
      await reply(
        sock,
        chatJid,
        cleared
          ? '❎ Proses atau sesi aktif kamu berhasil dibatalkan. Kirim media baru kapan saja jika ingin mulai lagi.'
          : 'ℹ️ Tidak ada proses atau sesi yang sedang berjalan saat ini.',
        msg
      );
      return true;
    }

    case 'progress': {
      const sessions = sessionManager.listActiveMediaSessionsForUser(senderJid, chatJid);
      if (sessions.length === 0) {
        await reply(
          sock,
          chatJid,
          'ℹ️ Kamu tidak memiliki sesi media yang sedang aktif saat ini. Kirim video, gambar, atau link untuk memulai.',
          msg
        );
        return true;
      }
      const stateLabels: Record<string, string> = {
        MEDIA_RECEIVED: 'Media diterima',
        AWAITING_MEDIA_CHOICE: 'Menunggu pilihan (1/2/3)',
        AWAITING_AUDIO: 'Menunggu file audio / voice note',
        AWAITING_FINAL_CONFIRMATION: 'Menunggu konfirmasi akhir',
        QUEUED: 'Dalam antrean',
        PROCESSING: 'Sedang memproses media',
        UPLOADING: 'Mengunggah stiker & audio',
        SENDING: 'Mengirim ke WhatsApp',
      };
      const lines = sessions.map((s, idx) => {
        const remainSec = Math.max(0, Math.round((new Date(s.expiresAt).getTime() - Date.now()) / 1000));
        const remainMin = Math.ceil(remainSec / 60);
        const trimInfo =
          s.trimStart != null && s.trimEnd != null ? ` · Potong: ${s.trimStart}s-${s.trimEnd}s` : '';
        return `${idx + 1}. *${s.sessionId}* (${s.inputMediaType})\n   Status: ${stateLabels[s.sessionState] || s.sessionState}\n   Setelan: Crop ${s.cropMode} · Kualitas ${s.qualityPreset}${trimInfo}\n   Kedaluwarsa: ~${remainMin} menit lagi`;
      });
      await reply(sock, chatJid, `*Status Sesi Aktif Kamu*\n\n${lines.join('\n\n')}`, msg);
      return true;
    }

    case 'riwayat':
    case 'history': {
      const jobs = listStickerJobs({ userId: user.id, limit: 5 });
      if (jobs.length === 0) {
        await reply(
          sock,
          chatJid,
          'Kamu belum memiliki riwayat pembuatan stiker. Kirim gambar, video, atau link TikTok untuk mencoba!',
          msg
        );
        return true;
      }
      const lines = jobs.map((j, i) => {
        const icon = j.status === 'SUCCESS' ? '✅' : j.status === 'FAILED' ? '❌' : '⏳';
        const dur = j.processingTimeMs != null ? ` (${(j.processingTimeMs / 1000).toFixed(1)}s)` : '';
        const retryNote = j.canRetry ? ' · _bisa ulangi_' : '';
        return `${i + 1}. ${icon} *${j.jobId}*${dur}\n   ${j.inputType} → ${j.outputType} · ${j.status}${retryNote}`;
      });
      await reply(
        sock,
        chatJid,
        `*5 Riwayat Stiker Terakhir Kamu*\n\n${lines.join('\n\n')}\n\nJika ada proses gagal terbaru, ketik *ulangi* untuk mencoba lagi.`,
        msg
      );
      return true;
    }

    case 'ulangi':
    case 'retry': {
      if (onRetryJob) {
        const retried = await onRetryJob({ sock, msg, chatJid, senderJid, user });
        if (retried) return true;
      }
      const retryable = getRetryableFailedJobForUser(user.id);
      if (!retryable) {
        await reply(
          sock,
          chatJid,
          'ℹ️ Tidak ditemukan proses gagal terbaru yang masih memiliki media sumber untuk diulang. Silakan kirim ulang medianya ya.',
          msg
        );
      }
      return true;
    }

    case 'potong': {
      const parsedTrim = parseTrimRange(argsText, cfg.maxStickerDuration);
      if (!parsedTrim.ok) {
        await reply(sock, chatJid, `⚠️ ${parsedTrim.error}`, msg);
        return true;
      }
      const quotedId = msg.message?.extendedTextMessage?.contextInfo?.stanzaId || null;
      const targetSession = sessionManager.findCustomizableSession(senderJid, chatJid, quotedId);
      if (!targetSession) {
        await reply(
          sock,
          chatJid,
          'ℹ️ Belum ada video aktif yang siap dipotong. Kirim video terlebih dahulu, lalu ketik *potong 00:02-00:05* sebelum memilih hasil stiker.',
          msg
        );
        return true;
      }
      if (targetSession.inputMediaType === 'image' || targetSession.inputMediaType === 'url_image') {
        await reply(sock, chatJid, 'ℹ️ Pemotongan durasi hanya berlaku untuk input video.', msg);
        return true;
      }
      sessionManager.updateMediaSession(targetSession.sessionId, {
        trimStart: parsedTrim.startSeconds,
        trimEnd: parsedTrim.endSeconds,
        refreshTtl: true,
      });
      await reply(
        sock,
        chatJid,
        `✂️ Potongan video diatur ke *${parsedTrim.formatted}* (${(parsedTrim.endSeconds - parsedTrim.startSeconds).toFixed(1)} detik).\nSekarang balas angka *1*, *2*, atau *3* untuk melanjutkan proses!`,
        msg
      );
      return true;
    }

    case 'crop': {
      const crop = parseCropArg(argsText);
      if (!crop) {
        await reply(
          sock,
          chatJid,
          'Format: *crop <fit|fill|center>*\n• *fit* — Gambar/video utuh dengan ruang transparan\n• *fill* — Penuh satu kotak stiker 512×512\n• *center* — Potong tepat di bagian tengah',
          msg
        );
        return true;
      }
      updateStickerUserSettings(user.id, { preferredCrop: crop });
      const active = sessionManager.findCustomizableSession(senderJid, chatJid, null);
      if (active) {
        sessionManager.updateMediaSession(active.sessionId, { cropMode: crop, refreshTtl: true });
      }
      await reply(
        sock,
        chatJid,
        `🖼️ Mode crop diatur ke *${crop}*${active ? ' (diterapkan ke sesi aktif kamu juga)' : ' sebagai setelan utamamu'}.`,
        msg
      );
      return true;
    }

    case 'kualitas':
    case 'quality': {
      const quality = parseQualityArg(argsText);
      if (!quality) {
        await reply(
          sock,
          chatJid,
          'Format: *kualitas <small|balanced|high>*\n• *small* — Ukuran file ringan & cepat\n• *balanced* — Seimbang antara kejernihan & ukuran\n• *high* — Kualitas visual & audio paling tajam',
          msg
        );
        return true;
      }
      updateStickerUserSettings(user.id, { preferredQuality: quality });
      const active = sessionManager.findCustomizableSession(senderJid, chatJid, null);
      if (active) {
        sessionManager.updateMediaSession(active.sessionId, { qualityPreset: quality, refreshTtl: true });
      }
      await reply(
        sock,
        chatJid,
        `✨ Kualitas stiker diatur ke *${quality}*${active ? ' (diterapkan ke sesi aktif kamu juga)' : ' sebagai setelan utamamu'}.`,
        msg
      );
      return true;
    }

    case 'status': {
      const waStatus = whatsappManager.getStatus(false);
      const mediaCaps = await probeMediaCapabilities();
      const compat = getSoundStickerCompatibility(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
      const uptime = whatsappManager.getUptimeSeconds();
      const mins = Math.floor(uptime / 60);
      const secs = uptime % 60;
      const settings = getStickerUserSettings(user.id);
      const soundLabel =
        compat.activeMode === 'native_field_134'
          ? 'Native Field 134 Siap (Single Message)'
          : compat.activeMode === 'fallback_sticker_plus_audio'
            ? 'Fallback Manual Aktif'
            : compat.activeMode === 'disabled'
              ? 'Dinonaktifkan'
              : 'Tidak Kompatibel';
      const text =
        `*STATUS ${cfg.botName}*\n\n` +
        `• WhatsApp: ${waStatus.connectionState.toUpperCase()}\n` +
        `• Media Engine: ${mediaCaps.ffmpegAvailable && mediaCaps.libopus ? 'Siap (FFmpeg + Opus + Sharp)' : 'Terbatas'}\n` +
        `• Sound Sticker: ${soundLabel}\n` +
        `• Proses Aktif: ${sessionManager.getProcessingCount()}\n` +
        `• Setelanmu: Crop ${settings.preferredCrop} · Kualitas ${settings.preferredQuality}\n` +
        `• Uptime: ${mins}m ${secs}s · Versi v${appConfig.appVersion}`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'info': {
      const rendered = renderTemplatePlaceholders(
        `*${cfg.botName}* (v${appConfig.appVersion})\n\n${cfg.description}\n\n${cfg.infoText}\n\n_${cfg.footer}_`,
        {
          pushName: user.pushName,
          phone: user.phone,
          botName: cfg.botName,
          version: appConfig.appVersion,
        }
      );
      await reply(sock, chatJid, rendered, msg);
      return true;
    }

    case 'help': {
      const text =
        `*Panduan Lengkap ${cfg.botName} v${appConfig.appVersion}*\n\n` +
        `Semua perintah di bawah bisa dikirim *dengan atau tanpa* tanda seru (*!*) atau titik (*.*):\n\n` +
        `• *menu* — Menu utama bot\n` +
        `• *stiker* — Panduan stiker gambar/video/link\n` +
        `• *sound* — Panduan sound sticker & ganti audio\n` +
        `• *potong <awal-akhir>* — Potong durasi video (cth: potong 00:02-00:05)\n` +
        `• *crop <fit|fill|center>* — Mode pemotongan frame\n` +
        `• *kualitas <small|balanced|high>* — Preset kualitas stiker\n` +
        `• *progress* — Cek status sesi aktif\n` +
        `• *riwayat* — Lihat 5 proses terakhir\n` +
        `• *ulangi* — Ulangi proses gagal terakhir\n` +
        `• *batal* — Batalkan sesi aktif\n` +
        `• *bug [keluhan]* — Laporkan kendala\n` +
        `• *myreports* — Cek laporan bug milikmu\n` +
        `• *startinfo* / *stopinfo* — Atur pengumuman bot\n` +
        `• *!admin* — Menu khusus administrator`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'health': {
      const snapshot = await getSystemHealthSnapshot();
      await reply(sock, chatJid, formatCompactHealthSummary(snapshot, isVerifiedAdmin), msg);
      return true;
    }

    case 'startinfo': {
      setAnnouncementOptIn(senderIdentity?.pnJid || senderJid, true);
      await reply(sock, chatJid, formatStartInfoReply(cfg, true), msg);
      return true;
    }

    case 'stopinfo': {
      setAnnouncementOptIn(senderIdentity?.pnJid || senderJid, false);
      await reply(sock, chatJid, formatStartInfoReply(cfg, false), msg);
      return true;
    }

    case 'bug': {
      if (argsText.length >= 5) {
        const created = await createBugReport({
          userId: user.id,
          reporterPhone: user.phone,
          reporterName: user.pushName,
          description: argsText,
        });
        await reply(
          sock,
          chatJid,
          `✅ Laporan bug kamu tercatat dengan ID *${created.bugId}* (Kategori: ${created.category}). Tim admin akan segera meninjaunya.`,
          msg
        );
        return true;
      }

      const guide =
        `Ada kendala saat menggunakan *${cfg.botName}*?\n\n` +
        `Silakan jelaskan masalah yang kamu alami pada *pesan berikutnya* (atau ketik *batal* untuk membatalkan).\n\n` +
        `Contoh kendala:\n` +
        `• Video gagal diproses\n` +
        `• Link tidak terbaca\n` +
        `• Stiker tidak terkirim\n` +
        `• Sound sticker tidak mengeluarkan suara`;
      const sent = await reply(sock, chatJid, guide, msg);
      sessionManager.set({
        userJid: senderJid,
        chatJid,
        stage: 'AWAITING_BUG_DESCRIPTION',
        promptMessageId: sent?.key?.id || undefined,
      });
      return true;
    }

    case 'bugreport': {
      await reply(
        sock,
        chatJid,
        `*Panduan Laporan Masalah*\n\nKetik *bug* lalu jelaskan kendala kamu di pesan berikutnya, atau langsung tulis *bug [penjelasan masalah]*.\nGunakan *myreports* untuk memantau status laporanmu.`,
        msg
      );
      return true;
    }

    case 'myreports': {
      const reports = listBugReports({ userId: user.id, limit: 10 });
      if (reports.length === 0) {
        await reply(sock, chatJid, 'Kamu belum memiliki laporan bug. Ketik *bug* jika menemukan kendala.', msg);
        return true;
      }
      const lines = reports.map(
        (r, i) => `${i + 1}. *${r.bugId}* · ${r.status}\n   ${r.category}: ${r.description.slice(0, 70)}`
      );
      await reply(sock, chatJid, `*Laporan Bug Kamu*\n\n${lines.join('\n\n')}`, msg);
      return true;
    }

    case 'report': {
      if (!argsText) {
        await reply(
          sock,
          chatJid,
          `Gunakan *report [bugID]* untuk melihat detail laporan, atau ketik *bug* untuk membuat laporan baru.`,
          msg
        );
        return true;
      }
      const report = getBugReportById(argsText);
      if (!report) {
        await reply(sock, chatJid, `Laporan dengan ID *${argsText}* tidak ditemukan.`, msg);
        return true;
      }
      if (!isVerifiedAdmin && report.userId !== user.id) {
        await reply(sock, chatJid, 'Kamu tidak memiliki akses untuk melihat laporan tersebut.', msg);
        return true;
      }
      const text =
        `*Detail Laporan ${report.bugId}*\n` +
        `• Status: ${report.status}\n` +
        `• Kategori: ${report.category}\n` +
        `• Deskripsi: ${report.description}\n` +
        (report.adminNote ? `• Catatan Admin: ${report.adminNote}\n` : '') +
        `• Dibuat: ${new Date(report.createdAt).toLocaleString('id-ID')}`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    default:
      break;
  }

  // Admin Commands — unified PN + LID + Owner verification
  const admin = authResult.admin;
  if (!admin) {
    if (parsed.isAdminCommand && parsed.prefixUsed !== '') {
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: `UNAUTHORIZED_CMD_${cmd.toUpperCase()}`,
        target: argsText || '-',
        result: 'DENIED',
        details: `Non-admin attempted admin command (${senderIdentity?.resolutionSource || 'raw'})`,
      });
      await reply(sock, chatJid, '⛔ Perintah ini hanya tersedia untuk Administrator.', msg);
      return true;
    }
    return false;
  }

  const hasPerm = (perm: Permission): boolean => checkAdminPermission(identityArg, perm).allowed;

  const checkPerm = async (perm: Permission, actionName: string): Promise<boolean> => {
    if (hasPerm(perm)) return true;
    recordAuditLog({
      actorJid: senderJid,
      actorPhone: user.phone,
      action: actionName,
      target: argsText || '-',
      result: 'DENIED',
      details: `Missing permission: ${perm}`,
    });
    await reply(sock, chatJid, `⛔ Akses ditolak. Kamu membutuhkan izin *${perm}* untuk perintah ini.`, msg);
    return false;
  };

  const requireOwner = async (actionName: string): Promise<boolean> => {
    if (admin.role === 'OWNER') return true;
    recordAuditLog({
      actorJid: senderJid,
      actorPhone: user.phone,
      action: actionName,
      target: argsText || '-',
      result: 'DENIED',
      details: 'Owner-only command attempted by non-owner admin',
    });
    await reply(sock, chatJid, '⛔ Perintah ini hanya tersedia untuk *OWNER*.', msg);
    return false;
  };

  switch (cmd) {
    case 'admin': {
      const sections: string[] = [`*ADMIN MENU (${admin.role})*`];
      if (hasPerm('MANAGE_ADMINS')) {
        sections.push(
          `*ADMIN MANAGEMENT*\n• !adminlist\n• !addadmin [nomor]\n• !removeadmin [nomor]\n• !admininfo [nomor]\n• !permissions [nomor]\n• !setpermission [nomor] [perm1,perm2]`
        );
      }
      if (hasPerm('VIEW_USERS')) {
        sections.push(
          `*USER MANAGEMENT*\n• !users [halaman]\n• !user [nomor]\n• !searchuser [kata]\n• !activeusers\n• !newusers`
        );
      }
      if (hasPerm('VIEW_STATISTICS')) {
        sections.push(`*STATISTICS*\n• !stats\n• !topuser`);
      }
      if (hasPerm('SEND_BROADCAST')) {
        sections.push(`*ANNOUNCEMENT*\n• !broadcast [pesan]\n• !broadcaststats\n• !broadcastpreview\n• !broadcastcancel\n• !broadcasthelp`);
      }
      if (hasPerm('VIEW_BUG_REPORTS')) {
        sections.push(
          `*BUG MANAGEMENT*\n• !buglist\n• !bugdetail [bugID]\n• !bugstats` +
            (hasPerm('MANAGE_BUG_REPORTS')
              ? `\n• !bugreview [bugID]\n• !bugresolve [bugID]\n• !bugnote [bugID] [catatan]`
              : '')
        );
      }
      if (hasPerm('MANAGE_BOT_CONFIG') || hasPerm('MANAGE_WELCOME')) {
        sections.push(
          `*BOT CONFIGURATION*\n• !config\n• !setname [nama]\n• !setwelcome [pesan]\n• !setdescription [desc]\n• !setfooter [teks]\n• !setlanguage [id/en]\n• !resetwelcome`
        );
      }
      if (admin.role === 'OWNER') {
        sections.push(
          `*SYSTEM & COMPATIBILITY (OWNER)*\n• !health\n• !admincheck\n• !updatecheck\n• !updatehistory\n• !updatehealth`
        );
      }
      await reply(sock, chatJid, sections.join('\n\n'), msg);
      return true;
    }

    case 'adminlist': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_ADMIN_LIST'))) return true;
      const admins = listAdmins();
      const lines = admins.map(
        (a, i) =>
          `${i + 1}. *${a.role}* · ${a.phone}${a.pushName ? ` (${a.pushName})` : ''} · ${a.isActive ? 'Aktif' : 'Nonaktif'}${a.lidJid ? ' · [LID linked]' : ''}`
      );
      await reply(sock, chatJid, `*Daftar Administrator (${admins.length})*\n\n${lines.join('\n')}`, msg);
      return true;
    }

    case 'addadmin': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_ADD_ADMIN'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!addadmin [nomor]* (contoh: !addadmin 6281234567890)', msg);
        return true;
      }
      const res = await addAdminWithSocketResolution({
        phoneOrJid: argsText,
        actorJid: senderJid,
        actorPhone: user.phone,
        sock,
      });
      await reply(
        sock,
        chatJid,
        res.ok
          ? `✅ Administrator *${res.admin?.phone}* berhasil ditambahkan (${res.admin?.lidJid ? 'PN + LID tersinkron' : 'PN terdaftar'}).`
          : `❌ ${res.error}`,
        msg
      );
      return true;
    }

    case 'removeadmin': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_REMOVE_ADMIN'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!removeadmin [nomor]*', msg);
        return true;
      }
      const targetPhone = normalizePhone(argsText);
      const sent = await reply(
        sock,
        chatJid,
        `⚠️ Konfirmasi penghapusan admin *${targetPhone}*.\nKetik *KONFIRMASI* untuk melanjutkan atau *BATAL* untuk membatalkan.`,
        msg
      );
      sessionManager.set({
        userJid: senderJid,
        chatJid,
        stage: 'AWAITING_ADMIN_REMOVE_CONFIRM',
        promptMessageId: sent?.key?.id || undefined,
        payload: { targetPhone },
      });
      return true;
    }

    case 'admininfo': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_ADMIN_INFO'))) return true;
      const target = findAdminByIdentity(argsText);
      if (!target) {
        await reply(sock, chatJid, 'Administrator tidak ditemukan.', msg);
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Detail Admin*\n• Role: ${target.role}\n• Nomor: ${target.phone}\n• JID: ${target.jid}\n• PN JID: ${target.pnJid || '-'}\n• LID JID: ${target.lidJid || '-'}\n• Ditambahkan oleh: ${target.createdBy}\n• Tanggal: ${new Date(target.createdAt).toLocaleString('id-ID')}\n• Izin (${target.permissions.length}): ${target.permissions.join(', ')}`,
        msg
      );
      return true;
    }

    case 'permissions': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_PERMISSIONS'))) return true;
      const target = findAdminByIdentity(argsText);
      if (!target) {
        await reply(sock, chatJid, `Izin tersedia:\n${ALL_PERMISSIONS.join('\n')}`, msg);
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Hak Akses ${target.phone} (${target.role})*\n\n${target.permissions.join('\n')}`,
        msg
      );
      return true;
    }

    case 'setpermission': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_SET_PERMISSION'))) return true;
      const [phoneArg, permsRaw] = argsText.split(/\s+/, 2);
      if (!phoneArg || !permsRaw) {
        await reply(
          sock,
          chatJid,
          `Format: *!setpermission [nomor] [PERM1,PERM2]*\nIzin valid: ${ALL_PERMISSIONS.join(', ')}`,
          msg
        );
        return true;
      }
      const requested = permsRaw
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(isValidPermission);
      const res = setAdminPermissions({
        phoneOrJid: phoneArg,
        permissions: requested,
        actorJid: senderJid,
        actorPhone: user.phone,
      });
      await reply(
        sock,
        chatJid,
        res.ok
          ? `✅ Hak akses *${res.admin?.phone}* diperbarui: ${res.admin?.permissions.join(', ') || 'Tidak ada'}`
          : `❌ ${res.error}`,
        msg
      );
      return true;
    }

    case 'config': {
      if (!hasPerm('MANAGE_BOT_CONFIG') && !hasPerm('MANAGE_WELCOME')) {
        await checkPerm('MANAGE_BOT_CONFIG', 'CMD_CONFIG');
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Konfigurasi Bot v${appConfig.appVersion}*\n• Nama: ${cfg.botName}\n• Bahasa: ${cfg.language}\n• Konfirmasi Media: ${cfg.mediaConfirmationEnabled ? 'ON' : 'OFF'}\n• Sound Stickers Native: ${cfg.soundStickersEnabled ? 'ON' : 'OFF'}\n• Fallback Manual: ${cfg.soundStickerAllowFallback ? 'ON' : 'OFF (Strict Native)'}\n• Batas Concurrent/User: ${cfg.maxConcurrentJobsPerUser} · Cooldown: ${cfg.cooldownSeconds}s\n• Timeout Sesi: ${Math.round(cfg.sessionTtlSeconds / 60)} menit\n• Maintenance: ${cfg.maintenanceMode ? 'ON' : 'OFF'}`,
        msg
      );
      return true;
    }

    case 'setname': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_NAME'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!setname [nama bot]*', msg);
        return true;
      }
      const next = updateBotConfig({ botName: argsText });
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: 'SET_BOT_NAME',
        target: next.botName,
        result: 'SUCCESS',
      });
      await reply(sock, chatJid, `✅ Nama bot berhasil diubah menjadi *${next.botName}*.`, msg);
      return true;
    }

    case 'setwelcome': {
      if (!(await checkPerm('MANAGE_WELCOME', 'CMD_SET_WELCOME'))) return true;
      if (!argsText) {
        await reply(
          sock,
          chatJid,
          'Format: *!setwelcome [pesan]*\nPlaceholder: {pushName}, {phone}, {botName}, {date}, {time}, {version}',
          msg
        );
        return true;
      }
      updateBotConfig({ welcomeMessage: argsText });
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: 'SET_WELCOME',
        target: 'welcome_message',
        result: 'SUCCESS',
      });
      await reply(sock, chatJid, '✅ Welcome message berhasil diperbarui.', msg);
      return true;
    }

    case 'resetwelcome': {
      if (!(await checkPerm('MANAGE_WELCOME', 'CMD_RESET_WELCOME'))) return true;
      resetWelcomeMessage();
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: 'RESET_WELCOME',
        target: 'welcome_message',
        result: 'SUCCESS',
      });
      await reply(sock, chatJid, '✅ Welcome message dikembalikan ke pengaturan awal.', msg);
      return true;
    }

    case 'setdescription': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_DESCRIPTION'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!setdescription [deskripsi]*', msg);
        return true;
      }
      updateBotConfig({ description: argsText });
      await reply(sock, chatJid, '✅ Deskripsi bot berhasil diperbarui.', msg);
      return true;
    }

    case 'setfooter': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_FOOTER'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!setfooter [teks]*', msg);
        return true;
      }
      updateBotConfig({ footer: argsText });
      await reply(sock, chatJid, '✅ Footer pesan berhasil diperbarui.', msg);
      return true;
    }

    case 'setlanguage': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_LANGUAGE'))) return true;
      const lang = argsText.toLowerCase();
      if (lang !== 'id' && lang !== 'en') {
        await reply(sock, chatJid, 'Format: *!setlanguage id* atau *!setlanguage en*', msg);
        return true;
      }
      updateBotConfig({ language: lang });
      await reply(sock, chatJid, `✅ Bahasa bot diatur ke *${lang.toUpperCase()}*.`, msg);
      return true;
    }

    case 'users':
    case 'activeusers':
    case 'newusers': {
      if (!(await checkPerm('VIEW_USERS', 'CMD_LIST_USERS'))) return true;
      const page = Math.max(1, Number.parseInt(argsText, 10) || 1);
      const filter = cmd === 'activeusers' ? 'active' : cmd === 'newusers' ? 'new' : 'all';
      const data = listUsers({ filter, page, pageSize: 8 });
      const stats = getUserStatistics();
      const header =
        `╭━━━ USER DATABASE (${filter.toUpperCase()}) ━━━╮\n` +
        `│ Total Pengguna: ${stats.totalUsers}\n` +
        `│ Pengguna Aktif (7h): ${stats.activeWeek}\n` +
        `│ Pengguna Baru (24j): ${stats.newToday}\n` +
        `│ Total Stiker Berhasil: ${stats.totalSuccess}\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━╯`;

      if (data.users.length === 0) {
        await reply(sock, chatJid, `${header}\n\nTidak ada pengguna pada halaman ${page}.`, msg);
        return true;
      }

      const items = data.users.map(
        (u, idx) =>
          `${(page - 1) * 8 + idx + 1}. ${u.pushName || 'Tanpa Nama'}\n` +
          `   Nomor: ${u.phone}\n` +
          `   Aktif terakhir: ${new Date(u.lastSeen).toLocaleDateString('id-ID')}\n` +
          `   Penggunaan: ${u.totalUsage} · Sukses: ${u.successfulJobs} · Gagal: ${u.failedJobs}`
      );
      const totalPages = Math.max(1, Math.ceil(data.total / 8));
      await reply(
        sock,
        chatJid,
        `${header}\n\n${items.join('\n\n')}\n\nHalaman ${page}/${totalPages} · Ketik *!user [nomor]* untuk detail.`,
        msg
      );
      return true;
    }

    case 'searchuser': {
      if (!(await checkPerm('VIEW_USERS', 'CMD_SEARCH_USER'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!searchuser [nomor/nama]*', msg);
        return true;
      }
      const res = listUsers({ search: argsText, page: 1, pageSize: 10 });
      if (res.users.length === 0) {
        await reply(sock, chatJid, `Tidak ditemukan pengguna dengan kata kunci "${argsText}".`, msg);
        return true;
      }
      const lines = res.users.map(
        (u, i) => `${i + 1}. ${u.pushName || 'User'} · ${u.phone} (${u.successfulJobs} stiker)`
      );
      await reply(sock, chatJid, `*Hasil Pencarian (${res.total})*\n\n${lines.join('\n')}`, msg);
      return true;
    }

    case 'user': {
      if (!(await checkPerm('VIEW_USERS', 'CMD_USER_DETAIL'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!user [nomor]*', msg);
        return true;
      }
      const target = getUserByIdentifier(argsText);
      if (!target) {
        await reply(sock, chatJid, 'Pengguna tidak ditemukan.', msg);
        return true;
      }
      const jobs = listStickerJobs({ userId: target.id, limit: 5 });
      const jobLines = jobs.map(
        (j) => `• ${j.jobId} · ${j.inputType} → ${j.outputType} [${j.status}] (${j.processingTimeMs ?? 0}ms)`
      );
      const text =
        `*IDENTITAS PENGGUNA*\n` +
        `• Nama: ${target.pushName || '-'}\n` +
        `• Nomor: ${target.phone}\n` +
        `• ID: ${target.id}\n` +
        `• Terdaftar: ${new Date(target.firstSeen).toLocaleString('id-ID')}\n` +
        `• Terakhir aktif: ${new Date(target.lastSeen).toLocaleString('id-ID')}\n\n` +
        `*STATISTIK*\n` +
        `• Total penggunaan: ${target.totalUsage}\n` +
        `• Berhasil: ${target.successfulJobs} · Gagal: ${target.failedJobs}\n` +
        `• Sound: ${target.soundStickerCount} · Animated: ${target.animatedStickerCount} · Static: ${target.staticStickerCount}\n` +
        `• Input: TikTok(${target.tiktokCount}), Video(${target.videoCount}), Img(${target.imageCount}), Audio(${target.audioCount})\n\n` +
        `*RIWAYAT STIKER TERBARU*\n${jobLines.length > 0 ? jobLines.join('\n') : 'Belum ada riwayat.'}`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'stats': {
      if (!(await checkPerm('VIEW_STATISTICS', 'CMD_STATS'))) return true;
      const s = getUserStatistics();
      await reply(
        sock,
        chatJid,
        `*STATISTIK PENGGUNAAN*\n\n` +
          `• Total pengguna: ${s.totalUsers}\n` +
          `• Aktif hari ini: ${s.activeToday}\n` +
          `• Aktif minggu ini: ${s.activeWeek}\n` +
          `• Pengguna baru hari ini: ${s.newToday}\n` +
          `• Pengguna baru bulan ini: ${s.newMonth}\n` +
          `• Total penggunaan: ${s.totalUsage}\n` +
          `• Stiker berhasil: ${s.totalSuccess}\n` +
          `• Proses gagal: ${s.totalFailed}\n` +
          `• Media terpopuler: ${s.topMediaType}\n` +
          `• Jam ramai: ${s.peakHour}`,
        msg
      );
      return true;
    }

    case 'topuser': {
      if (!(await checkPerm('VIEW_STATISTICS', 'CMD_TOP_USER'))) return true;
      const top = listUsers({ sort: 'total_usage', order: 'desc', page: 1, pageSize: 10 });
      if (top.users.length === 0) {
        await reply(sock, chatJid, 'Belum ada data pengguna.', msg);
        return true;
      }
      const lines = top.users.map(
        (u, i) => `${i + 1}. ${u.pushName || u.phone} (${u.phone}) — ${u.totalUsage}x (${u.successfulJobs} sukses)`
      );
      await reply(sock, chatJid, `*TOP PENGGUNA*\n\n${lines.join('\n')}`, msg);
      return true;
    }

    case 'broadcasthelp': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST_HELP'))) return true;
      await reply(
        sock,
        chatJid,
        `*Panduan Broadcast*\n• *!broadcast [pesan]* — Buat draf & minta konfirmasi\n• *!broadcastpreview* — Lihat draf terakhir\n• *!broadcaststats* — Statistik broadcast terakhir\n• *!broadcastcancel* — Batalkan broadcast aktif`,
        msg
      );
      return true;
    }

    case 'broadcast': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!broadcast [pesan pengumuman]*', msg);
        return true;
      }
      const { broadcast, targetCount } = createDraftBroadcast({
        message: argsText,
        createdBy: user.phone,
      });
      if (targetCount === 0) {
        cancelBroadcast(broadcast.broadcastId);
        await reply(sock, chatJid, 'Tidak ada penerima aktif yang mengizinkan pengumuman saat ini.', msg);
        return true;
      }
      const confirmBox =
        `╭━━ BROADCAST CONFIRMATION ━━╮\n` +
        `│ ID: ${broadcast.broadcastId}\n` +
        `│ Target penerima: ${targetCount}\n` +
        `│ Pesan: ${argsText.slice(0, 60)}${argsText.length > 60 ? '...' : ''}\n` +
        `│ Status: Menunggu konfirmasi\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `Ketik *KONFIRMASI* untuk melanjutkan atau *BATAL* untuk membatalkan.`;
      const sent = await reply(sock, chatJid, confirmBox, msg);
      sessionManager.set({
        userJid: senderJid,
        chatJid,
        stage: 'AWAITING_BROADCAST_CONFIRM',
        promptMessageId: sent?.key?.id || undefined,
        payload: { broadcastId: broadcast.broadcastId },
      });
      return true;
    }

    case 'broadcastpreview': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST_PREVIEW'))) return true;
      const latest = listBroadcasts(1)[0];
      if (!latest) {
        await reply(sock, chatJid, 'Belum ada draf atau riwayat broadcast.', msg);
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Preview Broadcast (${latest.broadcastId})*\nStatus: ${latest.status} · Target: ${latest.totalRecipients}\n\n${latest.message}`,
        msg
      );
      return true;
    }

    case 'broadcaststats': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST_STATS'))) return true;
      const latest = listBroadcasts(1)[0];
      if (!latest) {
        await reply(sock, chatJid, 'Belum ada data broadcast.', msg);
        return true;
      }
      const pending = Math.max(0, latest.totalRecipients - (latest.successful + latest.failed + latest.skipped));
      await reply(
        sock,
        chatJid,
        `*Laporan Broadcast (${latest.broadcastId})*\n• Status: ${latest.status}\n• Total penerima: ${latest.totalRecipients}\n• Berhasil terkirim: ${latest.successful}\n• Gagal terkirim: ${latest.failed}\n• Dilewati: ${latest.skipped}\n• Belum diproses: ${pending}`,
        msg
      );
      return true;
    }

    case 'broadcastcancel': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST_CANCEL'))) return true;
      const latest = listBroadcasts(5).find((b) =>
        ['PENDING_CONFIRMATION', 'QUEUED', 'SENDING'].includes(b.status)
      );
      if (!latest) {
        await reply(sock, chatJid, 'Tidak ada proses broadcast yang sedang berjalan.', msg);
        return true;
      }
      cancelBroadcast(latest.broadcastId);
      await reply(sock, chatJid, `✅ Broadcast *${latest.broadcastId}* dibatalkan.`, msg);
      return true;
    }

    case 'buglist': {
      if (!(await checkPerm('VIEW_BUG_REPORTS', 'CMD_BUG_LIST'))) return true;
      const bugs = listBugReports({ limit: 10 });
      if (bugs.length === 0) {
        await reply(sock, chatJid, 'Belum ada laporan bug.', msg);
        return true;
      }
      const lines = bugs.map(
        (b) => `• *${b.bugId}* [${b.status}] (${b.category})\n  Pelapor: ${b.reporterPhone} — ${b.description.slice(0, 60)}`
      );
      await reply(sock, chatJid, `*Daftar Laporan Bug Terbaru*\n\n${lines.join('\n\n')}`, msg);
      return true;
    }

    case 'bugdetail': {
      if (!(await checkPerm('VIEW_BUG_REPORTS', 'CMD_BUG_DETAIL'))) return true;
      const bug = getBugReportById(argsText);
      if (!bug) {
        await reply(sock, chatJid, 'Laporan bug tidak ditemukan.', msg);
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*${bug.bugId}* [${bug.status}]\n• Pelapor: ${bug.reporterName || '-'} (${bug.reporterPhone})\n• Kategori: ${bug.category}\n• Deskripsi: ${bug.description}\n` +
          (bug.relatedJobId ? `• Job ID: ${bug.relatedJobId}\n` : '') +
          (bug.adminNote ? `• Catatan Admin: ${bug.adminNote}\n` : ''),
        msg
      );
      return true;
    }

    case 'bugreview':
    case 'bugresolve': {
      if (!(await checkPerm('MANAGE_BUG_REPORTS', 'CMD_BUG_STATUS'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, `Format: *!${cmd} [bugID]*`, msg);
        return true;
      }
      const nextStatus = cmd === 'bugresolve' ? 'RESOLVED' : 'REVIEWING';
      const updated = updateBugReport({ bugId: argsText, status: nextStatus });
      if (!updated) {
        await reply(sock, chatJid, 'Laporan bug tidak ditemukan.', msg);
        return true;
      }
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: `BUG_${nextStatus}`,
        target: updated.bugId,
        result: 'SUCCESS',
      });
      await reply(sock, chatJid, `✅ Laporan *${updated.bugId}* diubah ke status *${updated.status}*.`, msg);
      return true;
    }

    case 'bugnote': {
      if (!(await checkPerm('MANAGE_BUG_REPORTS', 'CMD_BUG_NOTE'))) return true;
      const spaceIdx = argsText.search(/\s/);
      if (spaceIdx === -1) {
        await reply(sock, chatJid, 'Format: *!bugnote [bugID] [catatan]*', msg);
        return true;
      }
      const bugId = argsText.slice(0, spaceIdx);
      const note = argsText.slice(spaceIdx + 1).trim();
      const updated = updateBugReport({ bugId, adminNote: note });
      if (!updated) {
        await reply(sock, chatJid, 'Laporan bug tidak ditemukan.', msg);
        return true;
      }
      await reply(sock, chatJid, `✅ Catatan admin disimpan untuk *${updated.bugId}*.`, msg);
      return true;
    }

    case 'bugstats': {
      if (!(await checkPerm('VIEW_BUG_REPORTS', 'CMD_BUG_STATS'))) return true;
      const bs = getBugStats();
      await reply(
        sock,
        chatJid,
        `*Statistik Bug Report*\n• Total: ${bs.TOTAL}\n• NEW: ${bs.NEW}\n• REVIEWING: ${bs.REVIEWING}\n• IN_PROGRESS: ${bs.IN_PROGRESS}\n• RESOLVED: ${bs.RESOLVED}\n• REJECTED: ${bs.REJECTED}`,
        msg
      );
      return true;
    }

    case 'admincheck': {
      if (!(await requireOwner('CMD_ADMIN_CHECK'))) return true;
      const diag = getAdminAccessDiagnostics();
      const si = senderIdentity;
      const text =
        `*ADMIN ACCESS DIAGNOSTICS (OWNER)*\n` +
        `• Chat Type: ${si?.chatType || 'unknown'}\n` +
        `• Raw Sender JID: ${si?.rawSenderJid || senderJid}\n` +
        `• Normalized JID: ${si?.normalizedRawJid || senderJid}\n` +
        `• Resolved PN JID: ${si?.pnJid || '-'}\n` +
        `• Resolved LID JID: ${si?.lidJid || '-'}\n` +
        `• Extracted Phone: ${si?.phone || user.phone || '-'}\n` +
        `• Resolution Source: ${si?.resolutionSource || 'direct'}\n` +
        `• Matched Admin: ${admin.role} (${admin.phone}, ${admin.permissions.length} perms)\n` +
        `• Registry: ${diag.activeAdmins} aktif (${diag.lidMappedAdmins} punya LID, ${diag.knownPnLidMappingsCount} mapping cache)`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'updatecheck': {
      if (!(await requireOwner('CMD_UPDATE_CHECK'))) return true;
      const res = await runUpdateCheck({ actor: user.phone });
      const text =
        `*BAILEYS UPDATE CHECK*\n` +
        `• Versi App: v${appConfig.appVersion}\n` +
        `• Baileys Saat Ini: ${res.check.currentVersion}\n` +
        `• Baileys Terbaru: ${res.check.latestVersion || 'Gagal ambil'} (${res.check.updateTier})\n` +
        `• Keputusan Kebijakan: ${res.policy.decision}\n` +
        `• Catatan: ${res.policy.reason}\n` +
        `• Quality Gate: ${res.qualityGate.passed ? 'LULUS' : `GAGAL (${res.qualityGate.details.join('; ')})`}\n` +
        `• WA Web Compat: ${res.state.waWebVersion || '-'} (${res.state.waWebSource || '-'})`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'updatehistory': {
      if (!(await requireOwner('CMD_UPDATE_HISTORY'))) return true;
      const history = listUpdateHistory(6);
      if (history.length === 0) {
        await reply(sock, chatJid, 'Belum ada riwayat pengecekan/pembaruan Baileys.', msg);
        return true;
      }
      const lines = history.map(
        (h, i) =>
          `${i + 1}. *${h.previousBaileysVersion} → ${h.targetBaileysVersion}* [${h.updateType}]\n   Test: ${h.testStatus} · Status: ${h.deploymentStatus}\n   ${h.finalResult.slice(0, 80)}`
      );
      await reply(sock, chatJid, `*RIWAYAT UPDATE BAILEYS*\n\n${lines.join('\n\n')}`, msg);
      return true;
    }

    case 'updatehealth': {
      if (!(await requireOwner('CMD_UPDATE_HEALTH'))) return true;
      const [center, health] = await Promise.all([getUpdateCenterData(), getSystemHealthSnapshot()]);
      const text =
        `*UPDATE & SYSTEM HEALTH*\n` +
        `• App: v${center.state.currentAppVersion} · Baileys: ${center.state.currentBaileysVersion}\n` +
        `• Status Update: ${center.state.updateStatus} (Latest: ${center.state.latestBaileysVersion || '-'})\n` +
        `• WA Web Compat: ${center.state.compatibilityStatus} (${center.state.waWebVersion || '-'})\n` +
        `• Policy: ${center.state.policySummary}\n\n` +
        formatCompactHealthSummary(health, true);
      await reply(sock, chatJid, text, msg);
      return true;
    }

    default:
      return false;
  }
}
