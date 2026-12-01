import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { probeMediaCapabilities } from '../media/mediaProcessor';
import {
  addAdmin,
  findAdminByJidOrPhone,
  hasPermission,
  isValidPermission,
  listAdmins,
  normalizePhone,
  recordAuditLog,
  removeAdmin,
  setAdminPermissions,
} from '../services/adminService';
import {
  cancelBroadcast,
  countEligibleRecipients,
  createDraftBroadcast,
  getBroadcastById,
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
  getUserByIdentifier,
  getUserStatistics,
  listStickerJobs,
  listUsers,
  setAnnouncementOptIn,
} from '../services/userService';
import { ALL_PERMISSIONS, type Permission, type UserRecord } from '../../shared/types';
import { whatsappManager } from './connectionManager';
import { getSoundStickerCompatibility } from '../../services/soundSticker/soundSticker.service';

async function reply(sock: WASocket, chatJid: string, text: string, quoted?: WAMessage): Promise<WAMessage | undefined> {
  return sock.sendMessage(chatJid, { text }, { quoted });
}

export async function handleBotCommand(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  rawText: string;
}): Promise<boolean> {
  const { sock, msg, chatJid, senderJid, user, rawText } = params;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('!')) return false;

  const firstSpace = trimmed.search(/\s/);
  const cmd = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const argsText = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();
  const cfg = getBotConfig();
  const isEn = cfg.language === 'en';

  switch (cmd) {
    case '!menu': {
      const text = isEn
        ? `*${cfg.botName}*\n\nWelcome to the WhatsApp Sticker & Sound Sticker Hub!\n\n*STICKER MAKER*\n• !stiker — Guide to creating image/video stickers\n• !sound — Guide to creating sound stickers\n• !batal — Cancel current media process\n\n*BOT INFORMATION*\n• !status — Bot & engine status\n• !info — About this bot\n• !help — All commands\n\n*REPORT & SUPPORT*\n• !bug — Report an issue\n• !myreports — View your bug reports\n\n*PREFERENCES*\n• !startinfo — Enable announcements\n• !stopinfo — Disable announcements\n\n_${cfg.footer}_`
        : `*${cfg.botName}*\n\nSelamat datang di pusat pembuatan stiker WhatsApp!\n\n*STICKER MAKER*\n• !stiker — Panduan membuat stiker\n• !sound — Panduan membuat sound sticker\n• !batal — Batalkan proses yang berjalan\n\n*BOT INFORMATION*\n• !status — Status bot & media engine\n• !info — Informasi bot\n• !help — Daftar seluruh command\n\n*REPORT & SUPPORT*\n• !bug — Laporkan masalah atau bug\n• !myreports — Lihat laporan bug kamu\n\n*PREFERENSI*\n• !startinfo — Aktifkan pengumuman bot\n• !stopinfo — Matikan pengumuman bot\n\n_${cfg.footer}_`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case '!stiker': {
      const text =
        `*Panduan Membuat Stiker*\n\n` +
        `1. *Stiker Gambar*: Langsung kirim foto/gambar ke chat ini (tanpa command).\n` +
        `2. *Stiker Video (Animated)*: Langsung kirim video pendek (maks ${appConfig.defaultStickerDuration} detik diproses).\n` +
        `3. *Stiker TikTok*: Kirim link video TikTok publik.\n\n` +
        `Tips: Ketik *!sound* jika ingin membuat stiker bersuara.`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case '!sound': {
      const compat = getSoundStickerCompatibility(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
      const modeNote =
        compat.activeMode === 'native_field_134'
          ? 'Mode Native Sound Sticker aktif (1 pesan stiker animasi + audio OGG/Opus tertanam).'
          : compat.activeMode === 'fallback_sticker_plus_audio'
            ? 'Mode fallback manual diaktifkan admin (stiker + audio terpisah).'
            : compat.notes;
      const text =
        `*Panduan Membuat Sound Sticker*\n\n` +
        `• *Link TikTok*: Kirim link TikTok publik → bot otomatis mengambil video dan audio.\n` +
        `• *Video Bersuara*: Kirim video langsung yang memiliki suara.\n` +
        `• *Video Tanpa Suara / Gambar + Audio*: Kirim video/gambar lebih dulu, lalu *balas (reply)* pesan bot dengan audio atau voice note.\n\n` +
        `_${modeNote}_`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case '!batal': {
      const cleared = sessionManager.clear(senderJid, chatJid);
      await reply(
        sock,
        chatJid,
        cleared
          ? '✅ Proses atau sesi aktif kamu berhasil dibatalkan.'
          : 'ℹ️ Tidak ada proses atau sesi yang sedang berjalan saat ini.',
        msg
      );
      return true;
    }

    case '!status': {
      const waStatus = whatsappManager.getStatus(false);
      const mediaCaps = await probeMediaCapabilities();
      const compat = getSoundStickerCompatibility(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
      const uptime = whatsappManager.getUptimeSeconds();
      const mins = Math.floor(uptime / 60);
      const secs = uptime % 60;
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
        `• Server: Aktif\n` +
        `• Media Engine: ${mediaCaps.ffmpegAvailable && mediaCaps.libopus ? 'Siap (FFmpeg + Opus + Sharp)' : 'Terbatas'}\n` +
        `• Uptime: ${mins}m ${secs}s\n` +
        `• Proses Aktif: ${sessionManager.getProcessingCount()}\n` +
        `• Sound Sticker: ${soundLabel}\n` +
        `• Versi: v${appConfig.appVersion} (Baileys ${compat.baileysVersion})`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case '!info': {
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

    case '!help': {
      const text =
        `*Daftar Command ${cfg.botName}*\n\n` +
        `• !menu — Menu utama\n` +
        `• !stiker — Panduan stiker gambar/video/TikTok\n` +
        `• !sound — Panduan sound sticker\n` +
        `• !status — Status server & engine\n` +
        `• !batal — Batalkan sesi aktif\n` +
        `• !info — Informasi bot\n` +
        `• !bug — Buat laporan bug\n` +
        `• !myreports — Lihat laporan bug kamu\n` +
        `• !report [bugID] — Cek detail laporan\n` +
        `• !startinfo — Aktifkan pengumuman\n` +
        `• !stopinfo — Nonaktifkan pengumuman\n` +
        `• !admin — Menu khusus administrator`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case '!startinfo': {
      setAnnouncementOptIn(senderJid, true);
      await reply(sock, chatJid, '✅ Penerimaan pengumuman bot telah diaktifkan kembali.', msg);
      return true;
    }

    case '!stopinfo': {
      setAnnouncementOptIn(senderJid, false);
      await reply(
        sock,
        chatJid,
        '🔕 Kamu tidak akan menerima pengumuman broadcast lagi. Ketik *!startinfo* kapan saja untuk mengaktifkan kembali.',
        msg
      );
      return true;
    }

    case '!bug': {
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
        `Silakan jelaskan masalah yang kamu alami pada *pesan berikutnya* (atau ketik *!batal* untuk membatalkan).\n\n` +
        `Contoh kendala:\n` +
        `• Video gagal diproses\n` +
        `• Link TikTok tidak terbaca\n` +
        `• Stiker tidak terkirim\n` +
        `• Sound sticker tidak mengeluarkan suara\n` +
        `• Proses terlalu lama`;
      const sent = await reply(sock, chatJid, guide, msg);
      sessionManager.set({
        userJid: senderJid,
        chatJid,
        stage: 'AWAITING_BUG_DESCRIPTION',
        promptMessageId: sent?.key?.id || undefined,
      });
      return true;
    }

    case '!bugreport': {
      await reply(
        sock,
        chatJid,
        `*Panduan Laporan Masalah*\n\nKetik *!bug* lalu jelaskan kendala kamu di pesan berikutnya, atau langsung tulis *!bug [penjelasan masalah]*.\nGunakan *!myreports* untuk memantau status laporanmu.`,
        msg
      );
      return true;
    }

    case '!myreports': {
      const reports = listBugReports({ userId: user.id, limit: 10 });
      if (reports.length === 0) {
        await reply(sock, chatJid, 'Kamu belum memiliki laporan bug. Ketik *!bug* jika menemukan kendala.', msg);
        return true;
      }
      const lines = reports.map(
        (r, i) => `${i + 1}. *${r.bugId}* · ${r.status}\n   ${r.category}: ${r.description.slice(0, 70)}`
      );
      await reply(sock, chatJid, `*Laporan Bug Kamu*\n\n${lines.join('\n\n')}`, msg);
      return true;
    }

    case '!report': {
      if (!argsText) {
        await reply(
          sock,
          chatJid,
          `Gunakan *!report [bugID]* untuk melihat detail laporan, atau ketik *!bug* untuk membuat laporan baru.`,
          msg
        );
        return true;
      }
      const report = getBugReportById(argsText);
      if (!report) {
        await reply(sock, chatJid, `Laporan dengan ID *${argsText}* tidak ditemukan.`, msg);
        return true;
      }
      const isAdminUser = Boolean(findAdminByJidOrPhone(senderJid));
      if (!isAdminUser && report.userId !== user.id) {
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

  // Admin Commands below — strict JID validation
  const admin = findAdminByJidOrPhone(senderJid);
  if (!admin) {
    return false;
  }

  const checkPerm = async (perm: Permission, actionName: string): Promise<boolean> => {
    if (hasPermission(senderJid, perm)) return true;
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

  switch (cmd) {
    case '!admin': {
      const sections: string[] = [`*ADMIN MENU (${admin.role})*`];
      if (hasPermission(senderJid, 'MANAGE_ADMINS')) {
        sections.push(
          `*ADMIN MANAGEMENT*\n• !adminlist\n• !addadmin [nomor]\n• !removeadmin [nomor]\n• !admininfo [nomor]\n• !permissions [nomor]\n• !setpermission [nomor] [perm1,perm2]`
        );
      }
      if (hasPermission(senderJid, 'VIEW_USERS')) {
        sections.push(
          `*USER MANAGEMENT*\n• !users [halaman]\n• !user [nomor]\n• !searchuser [kata]\n• !activeusers\n• !newusers`
        );
      }
      if (hasPermission(senderJid, 'VIEW_STATISTICS')) {
        sections.push(`*STATISTICS*\n• !stats\n• !topuser`);
      }
      if (hasPermission(senderJid, 'SEND_BROADCAST')) {
        sections.push(`*ANNOUNCEMENT*\n• !broadcast [pesan]\n• !broadcaststats\n• !broadcastpreview\n• !broadcastcancel\n• !broadcasthelp`);
      }
      if (hasPermission(senderJid, 'VIEW_BUG_REPORTS')) {
        sections.push(
          `*BUG MANAGEMENT*\n• !buglist\n• !bugdetail [bugID]\n• !bugstats` +
            (hasPermission(senderJid, 'MANAGE_BUG_REPORTS')
              ? `\n• !bugreview [bugID]\n• !bugresolve [bugID]\n• !bugnote [bugID] [catatan]`
              : '')
        );
      }
      if (hasPermission(senderJid, 'MANAGE_BOT_CONFIG') || hasPermission(senderJid, 'MANAGE_WELCOME')) {
        sections.push(
          `*BOT CONFIGURATION*\n• !config\n• !setname [nama]\n• !setwelcome [pesan]\n• !setdescription [desc]\n• !setfooter [teks]\n• !setlanguage [id/en]\n• !resetwelcome`
        );
      }
      await reply(sock, chatJid, sections.join('\n\n'), msg);
      return true;
    }

    case '!adminlist': {
      const admins = listAdmins();
      const lines = admins.map(
        (a, i) => `${i + 1}. *${a.role}* · ${a.phone}${a.pushName ? ` (${a.pushName})` : ''} · ${a.isActive ? 'Aktif' : 'Nonaktif'}`
      );
      await reply(sock, chatJid, `*Daftar Administrator (${admins.length})*\n\n${lines.join('\n')}`, msg);
      return true;
    }

    case '!addadmin': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_ADD_ADMIN'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!addadmin [nomor]* (contoh: !addadmin 6281234567890)', msg);
        return true;
      }
      const res = addAdmin({
        phoneOrJid: argsText,
        actorJid: senderJid,
        actorPhone: user.phone,
      });
      await reply(
        sock,
        chatJid,
        res.ok
          ? `✅ Administrator *${res.admin?.phone}* berhasil ditambahkan dengan izin standar.`
          : `❌ ${res.error}`,
        msg
      );
      return true;
    }

    case '!removeadmin': {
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

    case '!admininfo': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_ADMIN_INFO'))) return true;
      const target = findAdminByJidOrPhone(argsText);
      if (!target) {
        await reply(sock, chatJid, 'Administrator tidak ditemukan.', msg);
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Detail Admin*\n• Role: ${target.role}\n• Nomor: ${target.phone}\n• JID: ${target.jid}\n• Ditambahkan oleh: ${target.createdBy}\n• Tanggal: ${new Date(target.createdAt).toLocaleString('id-ID')}\n• Izin (${target.permissions.length}): ${target.permissions.join(', ')}`,
        msg
      );
      return true;
    }

    case '!permissions': {
      if (!(await checkPerm('MANAGE_ADMINS', 'CMD_PERMISSIONS'))) return true;
      const target = findAdminByJidOrPhone(argsText);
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

    case '!setpermission': {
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

    case '!config': {
      if (!hasPermission(senderJid, 'MANAGE_BOT_CONFIG') && !hasPermission(senderJid, 'MANAGE_WELCOME')) {
        await checkPerm('MANAGE_BOT_CONFIG', 'CMD_CONFIG');
        return true;
      }
      await reply(
        sock,
        chatJid,
        `*Konfigurasi Bot*\n• Nama: ${cfg.botName}\n• Bahasa: ${cfg.language}\n• Gaya: ${cfg.communicationStyle}\n• Sound Stickers Native: ${cfg.soundStickersEnabled ? 'ON' : 'OFF'}\n• Fallback Manual: ${cfg.soundStickerAllowFallback ? 'ON' : 'OFF (Strict Native)'}\n• Maintenance: ${cfg.maintenanceMode ? 'ON' : 'OFF'}\n• Retensi: ${cfg.retentionDays} hari\n• Footer: ${cfg.footer}`,
        msg
      );
      return true;
    }

    case '!setname': {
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

    case '!setwelcome': {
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

    case '!resetwelcome': {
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

    case '!setdescription': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_DESCRIPTION'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!setdescription [deskripsi]*', msg);
        return true;
      }
      updateBotConfig({ description: argsText });
      await reply(sock, chatJid, '✅ Deskripsi bot berhasil diperbarui.', msg);
      return true;
    }

    case '!setfooter': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_SET_FOOTER'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *!setfooter [teks]*', msg);
        return true;
      }
      updateBotConfig({ footer: argsText });
      await reply(sock, chatJid, '✅ Footer pesan berhasil diperbarui.', msg);
      return true;
    }

    case '!setlanguage': {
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

    case '!users':
    case '!activeusers':
    case '!newusers': {
      if (!(await checkPerm('VIEW_USERS', 'CMD_LIST_USERS'))) return true;
      const page = Math.max(1, Number.parseInt(argsText, 10) || 1);
      const filter = cmd === '!activeusers' ? 'active' : cmd === '!newusers' ? 'new' : 'all';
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

    case '!searchuser': {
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

    case '!user': {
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

    case '!stats': {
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

    case '!topuser': {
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

    case '!broadcasthelp': {
      if (!(await checkPerm('SEND_BROADCAST', 'CMD_BROADCAST_HELP'))) return true;
      await reply(
        sock,
        chatJid,
        `*Panduan Broadcast*\n• *!broadcast [pesan]* — Buat draf & minta konfirmasi\n• *!broadcastpreview* — Lihat draf terakhir\n• *!broadcaststats* — Statistik broadcast terakhir\n• *!broadcastcancel* — Batalkan broadcast aktif`,
        msg
      );
      return true;
    }

    case '!broadcast': {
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

    case '!broadcastpreview': {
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

    case '!broadcaststats': {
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

    case '!broadcastcancel': {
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

    case '!buglist': {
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

    case '!bugdetail': {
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

    case '!bugreview':
    case '!bugresolve': {
      if (!(await checkPerm('MANAGE_BUG_REPORTS', 'CMD_BUG_STATUS'))) return true;
      if (!argsText) {
        await reply(sock, chatJid, `Format: *${cmd} [bugID]*`, msg);
        return true;
      }
      const nextStatus = cmd === '!bugresolve' ? 'RESOLVED' : 'REVIEWING';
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

    case '!bugnote': {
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

    case '!bugstats': {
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

    default:
      return false;
  }
}
