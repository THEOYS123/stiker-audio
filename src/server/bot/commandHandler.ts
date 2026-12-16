import fs from 'node:fs';
import path from 'node:path';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { extractAudioFromVideo, probeMediaCapabilities, probeMediaStream } from '../media/mediaProcessor';
import { resolveConfinedTempPath } from '../media/security';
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
import { DEFAULT_AUDIO_EDIT_SETTINGS, sessionManager } from '../services/sessionService';
import {
  countAllSoundFavorites,
  deleteSoundFavorite,
  getRetryableFailedJobForUser,
  getStickerUserSettings,
  getStudioJobMetrics,
  getUserByIdentifier,
  getUserStatistics,
  listSoundFavorites,
  listStickerJobs,
  listUsers,
  saveSoundFavorite,
  setAnnouncementOptIn,
  updateStickerUserSettings,
} from '../services/userService';
import {
  ALL_PERMISSIONS,
  type MediaSessionRecord,
  type Permission,
  type PlatformProviderId,
  type UserRecord,
} from '../../shared/types';
import { whatsappManager } from './connectionManager';
import { getSoundStickerCompatibility } from '../../services/soundSticker/soundSticker.service';
import { formatCompactHealthSummary, getDirSizeBytes, getSystemHealthSnapshot } from '../services/healthService';
import { getUpdateCenterData, runUpdateCheck } from '../../services/update/update.manager';
import { listUpdateHistory } from '../../services/update/update.logger';
import { providerRegistry } from '../../services/providers/provider.registry';
import {
  formatAudioEditMenu,
  formatMainMenuBox,
  formatStartInfoReply,
  formatStudioEntryPrompt,
  formatStudioSourcePrompt,
} from './conversation';
import type { SenderIdentity } from './senderIdentity';
import {
  parseAudioEditCommand,
  parseBotCommand,
  parseCropArg,
  parseQualityArg,
  parseTrimRange,
} from './commandParser';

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

export type StudioSessionCallback = (params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  session: MediaSessionRecord;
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
  onStudioPreview?: StudioSessionCallback;
  onStudioExecute?: StudioSessionCallback;
  onBatchExecute?: StudioSessionCallback;
}): Promise<boolean> {
  const {
    sock,
    msg,
    chatJid,
    senderJid,
    senderIdentity,
    user,
    rawText,
    onRetryJob,
    onStudioPreview,
    onStudioExecute,
    onBatchExecute,
  } = params;
  const identityArg: SenderIdentity | string = senderIdentity || senderJid;
  const authResult = checkAdminPermission(identityArg);
  const isVerifiedAdmin = authResult.allowed;
  const parsed = parseBotCommand(rawText, { allowUnprefixedAdmin: isVerifiedAdmin });
  if (!parsed) return false;

  const { command: cmd, argsText } = parsed;
  const cfg = getBotConfig();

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
      await reply(sock, chatJid, formatMainMenuBox(cfg, appConfig.appVersion), msg);
      return true;
    }

    case 'studio': {
      if (!cfg.studioEnabled) {
        await reply(sock, chatJid, 'ℹ️ Fitur *Image + Sound Studio* sedang dinonaktifkan sementara oleh admin.', msg);
        return true;
      }
      const existingImgSession = sessionManager
        .listActiveMediaSessionsForUser(senderJid, chatJid)
        .find(
          (s) =>
            (s.inputMediaType === 'image' || s.inputMediaType === 'url_image') &&
            Boolean(s.mediaPath) &&
            (s.sessionState === 'AWAITING_MEDIA_CHOICE' || s.sessionState === 'STUDIO_IMAGE_CHOICE')
        );
      const favs = listSoundFavorites(user.id);
      const ttlMin = Math.max(1, Math.round(cfg.sessionTtlSeconds / 60));

      if (existingImgSession) {
        const prompt = await reply(sock, chatJid, formatStudioSourcePrompt(cfg, favs, ttlMin), msg);
        sessionManager.updateMediaSession(existingImgSession.sessionId, {
          sessionState: 'STUDIO_SOURCE_CHOICE',
          studioStep: 'SOURCE_CHOICE',
          selectedMode: 'sound_sticker_image',
          promptMessageId: prompt?.key?.id || existingImgSession.promptMessageId,
          refreshTtl: true,
        });
        return true;
      }

      sessionManager.cancelUserMediaSessions(senderJid, chatJid);
      const settings = getStickerUserSettings(user.id);
      const prompt = await reply(sock, chatJid, formatStudioEntryPrompt(cfg), msg);
      sessionManager.createMediaSession({
        userId: user.id,
        userJid: senderJid,
        chatJid,
        promptMessageId: prompt?.key?.id || null,
        inputMediaType: 'image',
        sourcePlatform: 'whatsapp',
        sessionState: 'STUDIO_IMAGE_CHOICE',
        studioStep: 'IMAGE_CHOICE',
        mediaPath: null,
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
      });
      return true;
    }

    case 'batch': {
      sessionManager.cancelUserMediaSessions(senderJid, chatJid);
      const settings = getStickerUserSettings(user.id);
      const prompt = await reply(
        sock,
        chatJid,
        `📦 *BATCH STICKER MODE*\n\nKirimkan gambar/foto satu per satu (maks *${appConfig.maxBatchItems}* gambar).\nKetik *selesai* atau *lanjut* jika semua gambar sudah terkirim, atau ketik *batal* untuk membatalkan.`,
        msg
      );
      sessionManager.createMediaSession({
        userId: user.id,
        userJid: senderJid,
        chatJid,
        promptMessageId: prompt?.key?.id || null,
        inputMediaType: 'image',
        sourcePlatform: 'whatsapp',
        sessionState: 'BATCH_COLLECTING',
        mediaPath: null,
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
        batchItems: [],
      });
      return true;
    }

    case 'selesai':
    case 'lanjut': {
      const batchSession = sessionManager.findBatchSession(senderJid, chatJid);
      if (batchSession) {
        if (batchSession.batchItems.length === 0) {
          await reply(sock, chatJid, 'ℹ️ Belum ada gambar di antrean batch. Kirim foto dulu ya, atau ketik *batal*.', msg);
          return true;
        }
        if (onBatchExecute) {
          await onBatchExecute({ sock, msg, chatJid, senderJid, user, session: batchSession });
        }
        return true;
      }

      const studioSession = sessionManager.findStudioSession(senderJid, chatJid, null);
      if (!studioSession) {
        if (cmd === 'lanjut') {
          await reply(sock, chatJid, 'ℹ️ Belum ada sesi Studio atau Batch yang siap dilanjutkan. Ketik *studio* atau kirim media dulu ya.', msg);
          return true;
        }
        return false;
      }

      if (!studioSession.mediaPath) {
        await reply(sock, chatJid, 'ℹ️ Kirim gambar terlebih dahulu ke sesi Studio ya.', msg);
        return true;
      }
      if (!studioSession.audioPath) {
        await reply(sock, chatJid, 'ℹ️ Audio Studio belum dipilih. Kirim file audio, voice note, video, atau link media dulu ya.', msg);
        return true;
      }
      if (onStudioExecute) {
        await onStudioExecute({ sock, msg, chatJid, senderJid, user, session: studioSession });
      }
      return true;
    }

    case 'preview': {
      const studioSession = sessionManager.findStudioSession(senderJid, chatJid, null);
      if (!studioSession) {
        await reply(sock, chatJid, 'ℹ️ Mode preview tersedia saat kamu berada di *Image + Sound Studio*. Ketik *studio* atau kirim gambar dulu.', msg);
        return true;
      }
      if (onStudioPreview) {
        await onStudioPreview({ sock, msg, chatJid, senderJid, user, session: studioSession });
      }
      return true;
    }

    case 'audioedit': {
      const action = parseAudioEditCommand(argsText, cfg.maxStickerDuration);
      const customizable = sessionManager.findCustomizableSession(senderJid, chatJid, null);
      const userSettings = getStickerUserSettings(user.id);

      if (action.kind === 'error') {
        await reply(sock, chatJid, `⚠️ ${action.error}`, msg);
        return true;
      }

      if (action.kind === 'show_menu') {
        const currentEdit = customizable
          ? customizable.audioEditSettings
          : {
              ...DEFAULT_AUDIO_EDIT_SETTINGS,
              volumePercent: userSettings.defaultVolumePercent,
              normalize: userSettings.defaultNormalize,
              loopToFit: userSettings.defaultLoopAudio,
            };
        await reply(
          sock,
          chatJid,
          formatAudioEditMenu(
            cfg,
            currentEdit,
            customizable?.cropMode || userSettings.preferredCrop,
            customizable?.qualityPreset || userSettings.preferredQuality,
            customizable?.durationSeconds
          ),
          msg
        );
        return true;
      }

      if (action.kind === 'reset') {
        if (customizable) {
          sessionManager.updateMediaSession(customizable.sessionId, {
            audioEditSettings: { ...DEFAULT_AUDIO_EDIT_SETTINGS },
            trimStart: null,
            trimEnd: null,
            refreshTtl: true,
          });
        } else {
          updateStickerUserSettings(user.id, {
            defaultVolumePercent: 100,
            defaultNormalize: false,
            defaultLoopAudio: false,
          });
        }
        await reply(sock, chatJid, '🔄 Setelan Audio Editor dikembalikan ke default (100% vol, tanpa trim/loop/fade).', msg);
        return true;
      }

      if (customizable) {
        const nextEdit = {
          ...customizable.audioEditSettings,
          ...action.patch,
        };
        sessionManager.updateMediaSession(customizable.sessionId, {
          audioEditSettings: nextEdit,
          trimStart: nextEdit.trimStart,
          trimEnd: nextEdit.trimEnd,
          refreshTtl: true,
        });
        const readyNote =
          customizable.sessionState === 'STUDIO_AUDIO_EDIT' || customizable.sessionState === 'STUDIO_PREVIEW'
            ? '\nKetik *preview* untuk dengar/lihat pratinjau, atau *lanjut* untuk bikin stikernya!'
            : '';
        await reply(sock, chatJid, `🎛️ ${action.summary}.${readyNote}`, msg);
      } else {
        updateStickerUserSettings(user.id, {
          defaultVolumePercent: action.patch.volumePercent ?? userSettings.defaultVolumePercent,
          defaultNormalize: action.patch.normalize ?? userSettings.defaultNormalize,
          defaultLoopAudio: action.patch.loopToFit ?? userSettings.defaultLoopAudio,
        });
        await reply(sock, chatJid, `🎛️ ${action.summary} (disimpan ke setelan default akunmu).`, msg);
      }
      return true;
    }

    case 'reset': {
      const customizable = sessionManager.findCustomizableSession(senderJid, chatJid, null);
      if (customizable) {
        sessionManager.updateMediaSession(customizable.sessionId, {
          audioEditSettings: { ...DEFAULT_AUDIO_EDIT_SETTINGS },
          trimStart: null,
          trimEnd: null,
          cropMode: 'AUTO',
          qualityPreset: 'BALANCED',
          refreshTtl: true,
        });
        await reply(sock, chatJid, '🔄 Setelan audio, crop (AUTO), dan kualitas (BALANCED) pada sesi aktifmu sudah di-reset.', msg);
        return true;
      }
      updateStickerUserSettings(user.id, {
        preferredCrop: 'AUTO',
        preferredQuality: 'BALANCED',
        defaultVolumePercent: 100,
        defaultNormalize: false,
        defaultLoopAudio: false,
      });
      await reply(sock, chatJid, '🔄 Semua preferensi stiker dan audio kamu dikembalikan ke pengaturan default.', msg);
      return true;
    }

    case 'soundfav': {
      const active = sessionManager.findCustomizableSession(senderJid, chatJid, null);
      if (!active) {
        await reply(sock, chatJid, 'ℹ️ Kirim audio atau video di Studio dulu, lalu ketik *soundfav <nama>* untuk menyimpannya sebagai favorit.', msg);
        return true;
      }

      let sourceBuffer: Buffer | null = null;
      if (active.audioPath && fs.existsSync(active.audioPath)) {
        sourceBuffer = fs.readFileSync(active.audioPath);
      } else if (active.mediaPath && fs.existsSync(active.mediaPath) && active.hasOriginalAudio) {
        try {
          const extracted = await extractAudioFromVideo(fs.readFileSync(active.mediaPath), {
            maxDurationSeconds: cfg.maxStickerDuration,
          });
          sourceBuffer = extracted.opusBuffer;
        } catch {
          sourceBuffer = null;
        }
      }

      if (!sourceBuffer) {
        await reply(sock, chatJid, 'ℹ️ Sesi aktif belum punya file audio yang siap disimpan. Kirim audionya dulu ya.', msg);
        return true;
      }

      try {
        const opusRes = await extractAudioFromVideo(sourceBuffer, {
          maxDurationSeconds: cfg.maxStickerDuration,
          audioEdit: active.audioEditSettings,
        }).catch(async () => {
          const probePath = resolveConfinedTempPath(`favchk_${Date.now()}.bin`);
          fs.writeFileSync(probePath, sourceBuffer!);
          try {
            const p = await probeMediaStream(probePath);
            return { opusBuffer: sourceBuffer!, durationSeconds: p.durationSeconds || 3 };
          } finally {
            try {
              fs.unlinkSync(probePath);
            } catch {
              // ignore
            }
          }
        });

        const favName = argsText.trim() || `Sound ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
        const saved = saveSoundFavorite({
          userId: user.id,
          name: favName,
          opusBuffer: opusRes.opusBuffer,
          durationSeconds: opusRes.durationSeconds,
        });
        if (!saved.ok) {
          await reply(sock, chatJid, `⚠️ ${saved.error}`, msg);
          return true;
        }
        await reply(
          sock,
          chatJid,
          `⭐ Sound Favorite *${saved.favorite.name}* tersimpan (ID: *${saved.favorite.id}*, ${saved.favorite.durationSeconds.toFixed(1)}s).\nKetik *soundlist* untuk melihat daftar favoritmu.`,
          msg
        );
      } catch (err) {
        await reply(sock, chatJid, `❌ Gagal menyimpan Sound Favorite: ${err instanceof Error ? err.message : 'error'}`, msg);
      }
      return true;
    }

    case 'soundlist': {
      const favs = listSoundFavorites(user.id);
      if (favs.length === 0) {
        await reply(
          sock,
          chatJid,
          'ℹ️ Kamu belum punya Sound Favorite tersimpan. Saat sedang membuat Sound Sticker atau di *studio*, ketik *soundfav <nama>* untuk menyimpan audionya.',
          msg
        );
        return true;
      }
      const lines = favs.map(
        (f, i) =>
          `${i + 1}. *${f.name}* (${f.id})\n   Durasi: ${f.durationSeconds.toFixed(1)}s · Ukuran: ${Math.max(1, Math.round(f.sizeBytes / 1024))} KB`
      );
      await reply(
        sock,
        chatJid,
        `⭐ *SOUND FAVORITE KAMU (${favs.length})*\n\n${lines.join('\n\n')}\n\nGunakan *fav <nomor>* di Studio untuk pakai ulang, atau *sounddelete <id/nama>* untuk hapus.`,
        msg
      );
      return true;
    }

    case 'sounddelete': {
      if (!argsText) {
        await reply(sock, chatJid, 'Format: *sounddelete <nomor/nama/id>* (lihat daftar dengan *soundlist*).', msg);
        return true;
      }
      const removed = deleteSoundFavorite(user.id, argsText);
      await reply(
        sock,
        chatJid,
        removed
          ? `🗑️ Sound Favorite *${removed.name}* (${removed.id}) telah dihapus.`
          : `ℹ️ Sound Favorite "${argsText}" tidak ditemukan.`,
        msg
      );
      return true;
    }

    case 'video': {
      await reply(
        sock,
        chatJid,
        `🎬 Silakan kirim *video* langsung ke chat ini (maks ${cfg.maxVideoSizeMb} MB). Nanti kamu bisa pilih Animated, Sound Asli, Ganti Audio, Loop Audio, atau Mix Audio!`,
        msg
      );
      return true;
    }

    case 'image': {
      await reply(
        sock,
        chatJid,
        `🖼️ Silakan kirim *gambar/foto* langsung ke chat ini, atau ketik *studio* untuk masuk ke *Image + Sound Studio*!`,
        msg
      );
      return true;
    }

    case 'stiker':
    case 'sticker': {
      const text =
        `*Panduan Membuat Stiker v${appConfig.appVersion}*\n\n` +
        `1. *Kirim Gambar/Foto*: Pilih *Stiker biasa*, *Stiker + Sound* langsung, atau *Image + Sound Studio*.\n` +
        `2. *Kirim Video*: Pilih *Animated Sticker*, *Sound Sticker* (asli), *Ganti Audio*, *Loop Audio Asli*, atau *Mix Audio* (maks ${cfg.maxStickerDuration} detik).\n` +
        `3. *Kirim Link Publik*: Mendukung *TikTok*, *Reddit*, *Direct Video/Image/Audio URL*, dan halaman publik ber-OpenGraph.\n\n` +
        `Tips: Gunakan *studio*, *batch*, *audioedit*, *potong 00:02-00:05*, *crop circular*, atau *kualitas high*!`;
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
        `*Panduan Membuat Sound Sticker v${appConfig.appVersion}*\n\n` +
        `• *Video 5 Mode*: Kirim video lalu balas *2* (suara asli), *3* (ganti audio), *4* (loop audio asli), atau *5* (mix audio).\n` +
        `• *Image + Sound Studio*: Ketik *studio* atau kirim gambar → gabungkan foto dengan file audio, voice note, video, link, atau *Sound Favorite*!\n` +
        `• *Audio Editor*: Atur *trim*, *volume*, *loop*, *normalize*, dan *fade* via *audioedit*.\n\n` +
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
          'ℹ️ Kamu tidak memiliki sesi media yang sedang aktif saat ini. Kirim video, gambar, link, atau ketik *studio*.',
          msg
        );
        return true;
      }
      const stateLabels: Record<string, string> = {
        MEDIA_RECEIVED: 'Media diterima',
        AWAITING_MEDIA_CHOICE: 'Menunggu pilihan mode',
        AWAITING_AUDIO: 'Menunggu file audio / voice note',
        AWAITING_FINAL_CONFIRMATION: 'Menunggu konfirmasi akhir',
        STUDIO_IMAGE_CHOICE: 'Studio — Menunggu pilihan foto/gambar',
        STUDIO_SOURCE_CHOICE: 'Studio — Menunggu pilihan sumber sound',
        STUDIO_AWAITING_MEDIA: 'Studio — Menunggu kiriman audio/video/link',
        STUDIO_AUDIO_EDIT: 'Studio — Audio Editor (ketik preview/lanjut)',
        STUDIO_PREVIEW: 'Studio — Konfirmasi Preview (balas 1-4 / lanjut)',
        BATCH_COLLECTING: 'Batch Mode — Mengumpulkan gambar (ketik selesai)',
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
          'Kamu belum memiliki riwayat pembuatan stiker. Kirim gambar, video, link, atau ketik *studio* untuk mencoba!',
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
          'ℹ️ Belum ada video atau audio Studio yang siap dipotong. Kirim media dulu, lalu ketik *potong 00:02-00:05*.',
          msg
        );
        return true;
      }
      const isStudioAudio =
        targetSession.sessionState === 'STUDIO_AUDIO_EDIT' ||
        targetSession.sessionState === 'STUDIO_PREVIEW' ||
        targetSession.sessionState === 'STUDIO_AWAITING_MEDIA';

      if (!isStudioAudio && (targetSession.inputMediaType === 'image' || targetSession.inputMediaType === 'url_image')) {
        await reply(sock, chatJid, 'ℹ️ Untuk gambar tanpa suara, masuk ke *studio* atau pilih Sound Sticker dulu sebelum memotong audio.', msg);
        return true;
      }

      sessionManager.updateMediaSession(targetSession.sessionId, {
        trimStart: parsedTrim.startSeconds,
        trimEnd: parsedTrim.endSeconds,
        audioEditSettings: {
          ...targetSession.audioEditSettings,
          trimStart: parsedTrim.startSeconds,
          trimEnd: parsedTrim.endSeconds,
        },
        refreshTtl: true,
      });
      await reply(
        sock,
        chatJid,
        isStudioAudio
          ? `✂️ Potongan audio Studio diatur ke *${parsedTrim.formatted}* (${(parsedTrim.endSeconds - parsedTrim.startSeconds).toFixed(1)} detik).\nKetik *preview* untuk pratinjau atau *lanjut* untuk membuat stiker!`
          : `✂️ Potongan video diatur ke *${parsedTrim.formatted}* (${(parsedTrim.endSeconds - parsedTrim.startSeconds).toFixed(1)} detik).\nSekarang balas angka *1* sampai *5* untuk melanjutkan proses!`,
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
          'Format: *crop <auto|fit|fill|center|circular>*\n• *auto* — Pintar mengikuti rasio media\n• *fit* — Utuh dengan ruang transparan\n• *fill* — Penuh satu kotak stiker 512×512\n• *center* — Potong simetris di tengah\n• *circular* — Bentuk stiker bulat',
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
        `• Studio Image+Sound: ${cfg.studioEnabled ? 'Aktif' : 'Nonaktif'}\n` +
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
        `• *studio* — Image + Sound Studio 6 langkah\n` +
        `• *batch* — Mode banyak gambar sekaligus (*selesai* untuk proses)\n` +
        `• *audioedit* — Trim, volume, loop, normalize, fade\n` +
        `• *soundfav <nama>* / *soundlist* / *sounddelete* — Sound favorit\n` +
        `• *potong <awal-akhir>* — Potong durasi video/audio\n` +
        `• *crop <auto|fit|fill|center|circular>* — Framing stiker\n` +
        `• *kualitas <small|balanced|high>* — Preset kualitas stiker\n` +
        `• *preview* / *lanjut* / *reset* — Kontrol Studio\n` +
        `• *progress* / *riwayat* / *ulangi* / *batal* — Manajemen proses\n` +
        `• *bug [keluhan]* / *myreports* — Lapor kendala\n` +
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
        sections.push(`*STATISTICS & STUDIO*\n• !stats\n• !topuser\n• !studioinfo\n• !storageinfo`);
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
          `*BOT & STUDIO CONFIG*\n• !config\n• !studiotoggle [on/off]\n• !toggleprovider [id] [on/off]\n• !setname [nama]\n• !setwelcome [pesan]\n• !setdescription [desc]\n• !setfooter [teks]\n• !setlanguage [id/en]\n• !resetwelcome`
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
        `*Konfigurasi Bot v${appConfig.appVersion}*\n• Nama: ${cfg.botName}\n• Bahasa: ${cfg.language}\n• Image + Sound Studio: ${cfg.studioEnabled ? 'ON' : 'OFF'}\n• Konfirmasi Media: ${cfg.mediaConfirmationEnabled ? 'ON' : 'OFF'}\n• Sound Stickers Native: ${cfg.soundStickersEnabled ? 'ON' : 'OFF'}\n• Fallback Manual: ${cfg.soundStickerAllowFallback ? 'ON' : 'OFF (Strict Native)'}\n• Audio Default: Vol ${cfg.defaultAudioVolume}% · Normalize ${cfg.defaultAudioNormalize ? 'ON' : 'OFF'} · Loop ${cfg.defaultAudioLoop ? 'ON' : 'OFF'}\n• Batas Concurrent/User: ${cfg.maxConcurrentJobsPerUser} · Cooldown: ${cfg.cooldownSeconds}s\n• Timeout Sesi: ${Math.round(cfg.sessionTtlSeconds / 60)} menit\n• Maintenance: ${cfg.maintenanceMode ? 'ON' : 'OFF'}`,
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

    case 'studiotoggle': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_STUDIO_TOGGLE'))) return true;
      const arg = argsText.toLowerCase();
      let nextEnabled = !cfg.studioEnabled;
      if (arg === 'on' || arg === '1' || arg === 'enable' || arg === 'aktif') {
        nextEnabled = true;
      } else if (arg === 'off' || arg === '0' || arg === 'disable' || arg === 'nonaktif') {
        nextEnabled = false;
      } else if (arg && arg !== 'toggle') {
        await reply(sock, chatJid, 'Format: *!studiotoggle [on/off]*', msg);
        return true;
      }
      const next = updateBotConfig({ studioEnabled: nextEnabled });
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: 'STUDIO_TOGGLE',
        target: 'studio_enabled',
        result: 'SUCCESS',
        details: `studioEnabled=${next.studioEnabled}`,
      });
      await reply(
        sock,
        chatJid,
        `✅ *Image + Sound Studio* sekarang *${next.studioEnabled ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*.`,
        msg
      );
      return true;
    }

    case 'studioinfo': {
      if (!(await checkPerm('VIEW_STATISTICS', 'CMD_STUDIO_INFO'))) return true;
      const [metrics, health] = await Promise.all([
        Promise.resolve(getStudioJobMetrics()),
        getSystemHealthSnapshot(),
      ]);
      const sessions = sessionManager.getSessionsSummary();
      const favCount = countAllSoundFavorites();
      const text =
        `*STUDIO MONITOR SUMMARY (v${appConfig.appVersion})*\n` +
        `• Studio Status: ${cfg.studioEnabled ? 'ON' : 'OFF'}\n` +
        `• Image + Sound Jobs: ${metrics.imagePlusSoundSuccess}/${metrics.imagePlusSoundTotal} sukses\n` +
        `• Video + Sound Jobs: ${metrics.videoPlusSoundTotal}\n` +
        `• Native Field-134 Sukses: ${metrics.nativeSoundStickerSuccess} · Gagal: ${metrics.failedJobsTotal}\n` +
        `• Rata-rata Proses: ${metrics.averageProcessingMs}ms\n` +
        `• Sesi Aktif: ${sessions.totalActive} (Studio: ${sessions.activeStudioTotal}, Awaiting Audio: ${sessions.awaitingAudio}, Batch: ${sessions.activeBatchTotal})\n` +
        `• Workers: ${health.processing.activeWorkers}/${health.processing.maxWorkers} aktif · Queue: ${health.processing.queuedJobs}/${health.processing.maxQueueSize}\n` +
        `• Sound Favorites Tersimpan: ${favCount}\n` +
        `• Media Engine: ${health.mediaEngine.ffmpegAvailable && health.mediaEngine.libopus && health.mediaEngine.sharpAvailable ? 'FFmpeg + Opus + Sharp Ready' : 'Degraded'}`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    case 'toggleprovider': {
      if (!(await checkPerm('MANAGE_BOT_CONFIG', 'CMD_TOGGLE_PROVIDER'))) return true;
      const [rawId, rawState] = argsText.split(/\s+/, 2);
      if (!rawId) {
        const list = providerRegistry
          .listProviderStatuses()
          .map((p) => `• *${p.provider}* (${p.enabled ? 'ON' : 'OFF'}) — ${p.capability}`)
          .join('\n');
        await reply(
          sock,
          chatJid,
          `Format: *!toggleprovider <id> [on/off]*\n\n*Provider tersedia:*\n${list}`,
          msg
        );
        return true;
      }
      const providerId = rawId.toLowerCase() as PlatformProviderId;
      const current = providerRegistry.getProviderStatus(providerId);
      if (!current) {
        await reply(sock, chatJid, `❌ Provider *${rawId}* tidak ditemukan.`, msg);
        return true;
      }
      let nextEnabled = !current.enabled;
      const stateLower = (rawState || '').toLowerCase();
      if (stateLower === 'on' || stateLower === '1' || stateLower === 'enable') {
        nextEnabled = true;
      } else if (stateLower === 'off' || stateLower === '0' || stateLower === 'disable') {
        nextEnabled = false;
      }
      const updated = providerRegistry.setProviderEnabled(providerId, nextEnabled);
      recordAuditLog({
        actorJid: senderJid,
        actorPhone: user.phone,
        action: 'CMD_TOGGLE_PROVIDER',
        target: providerId,
        result: updated ? 'SUCCESS' : 'FAILED',
        details: `enabled=${updated?.enabled}`,
      });
      await reply(
        sock,
        chatJid,
        updated
          ? `✅ Provider *${updated.displayName}* (${updated.provider}) sekarang *${updated.enabled ? 'ON' : 'OFF'}*.`
          : `❌ Gagal memperbarui provider.`,
        msg
      );
      return true;
    }

    case 'storageinfo': {
      if (!(await checkPerm('VIEW_STATISTICS', 'CMD_STORAGE_INFO'))) return true;
      const health = await getSystemHealthSnapshot();
      const previewsBytes = getDirSizeBytes(appConfig.stickerPreviewDir);
      const favoritesBytes = getDirSizeBytes(appConfig.favoritesDir);
      const tempBytes = getDirSizeBytes(appConfig.tempDir);
      const retryBytes = getDirSizeBytes(appConfig.retryMediaDir);
      const favCount = countAllSoundFavorites();
      const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;
      const text =
        `*STORAGE & PERSISTENCE INFO*\n` +
        `• Data Dir: ${path.resolve(appConfig.dataDir)}\n` +
        `• SQLite DB: ${kb(health.database.dbSizeBytes)} (${health.database.integrityOk ? 'Integrity OK' : 'Check Needed'})\n` +
        `• Previews: ${kb(previewsBytes)}\n` +
        `• Sound Favorites (${favCount}): ${kb(favoritesBytes)}\n` +
        `• Retry Media Store: ${kb(retryBytes)}\n` +
        `• Temp Folder (${health.mediaEngine.tempFileCount} files): ${kb(tempBytes)}\n` +
        `• Disk Tersedia: ${health.mediaEngine.diskFreeMb != null ? `${health.mediaEngine.diskFreeMb} MB` : '-'}`;
      await reply(sock, chatJid, text, msg);
      return true;
    }

    default:
      return false;
  }
}
