import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  downloadMediaMessage,
  extractMessageContent,
  getContentType,
  isJidBroadcast,
  isJidNewsletter,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
} from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { logger, sanitizeErrorMessage } from '../logger';
import {
  imageToWebpSticker,
  probeMediaStream,
  saveStickerPreview,
  validateAudioBufferInput,
  videoToAnimatedWebp,
} from '../media/mediaProcessor';
import { resolveConfinedTempPath } from '../media/security';
import { extractFirstUrl } from '../media/tiktokProvider';
import { removeAdmin } from '../services/adminService';
import { cancelBroadcast, confirmAndQueueBroadcast } from '../services/broadcastService';
import { buildSafeDiagnosticSummary, createBugReport } from '../services/bugReportService';
import { getBotConfig, renderTemplatePlaceholders } from '../services/configService';
import { sessionManager } from '../services/sessionService';
import {
  attachRetryMediaToJob,
  completeStickerJob,
  countActiveJobsForUser,
  countTotalQueuedOrActiveJobs,
  createStickerJob,
  getRetryableFailedJobForUser,
  getStickerUserSettings,
  markWelcomeSent,
  updateJobStageStatus,
  upsertUserInteraction,
} from '../services/userService';
import { providerRegistry } from '../../services/providers/provider.registry';
import { processAndSendSoundSticker } from '../../services/soundSticker/soundSticker.service';
import type { BotConfig, MediaSessionRecord, SessionSelectedMode, UserRecord } from '../../shared/types';
import { resolveSenderIdentity, type SenderIdentity } from './senderIdentity';
import {
  formatAwaitingAudioPrompt,
  formatBotIdentityReply,
  formatImageChoicePrompt,
  formatProcessingText,
  formatSeriousErrorReply,
  formatVideoChoicePrompt,
  formatWelcomeNoticeSuffix,
  isBotIdentityQuestion,
} from './conversation';
import {
  checkDuplicateMediaHash,
  claimInboundMessageId,
  computeBufferHash,
  jobQueueService,
} from '../services/jobQueueService';
import { handleBotCommand } from './commandHandler';
import { parseTrimRange } from './commandParser';

export const NO_PENDING_MEDIA_AUDIO_REPLY =
  'Audio berhasil diterima, tetapi belum ada gambar atau video yang menunggu audio. Kirim gambar atau video terlebih dahulu.';

const lastMediaActionByUser = new Map<string, number>();

export type MediaBufferDownloader = (msg: WAMessage, sock: WASocket) => Promise<Buffer>;

let customMediaDownloader: MediaBufferDownloader | null = null;

export function setMediaBufferDownloader(fn: MediaBufferDownloader | null): void {
  customMediaDownloader = fn;
}

async function fetchIncomingMediaBuffer(msg: WAMessage, sock: WASocket): Promise<Buffer> {
  if (customMediaDownloader) {
    return customMediaDownloader(msg, sock);
  }
  return (await downloadMediaMessage(
    msg,
    'buffer',
    {},
    { logger: logger.child({ module: 'media-dl' }), reuploadRequest: sock.updateMediaMessage }
  )) as Buffer;
}

function extractTextFromMessage(msg: WAMessage): string {
  const content = extractMessageContent(msg.message);
  if (!content) return '';
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    ''
  ).trim();
}

function getQuotedStanzaId(msg: WAMessage): string | null {
  const content = extractMessageContent(msg.message);
  if (!content) return null;
  const type = getContentType(content);
  const inner = type ? (content[type] as { contextInfo?: { stanzaId?: string } } | undefined) : undefined;
  return inner?.contextInfo?.stanzaId || null;
}

async function sendStatusMsg(
  sock: WASocket,
  chatJid: string,
  text: string,
  quoted?: WAMessage
): Promise<WAMessage | undefined> {
  return sock.sendMessage(chatJid, { text }, { quoted });
}

async function updateProgressMsg(
  sock: WASocket,
  chatJid: string,
  editKey: WAMessageKey | undefined,
  text: string
): Promise<void> {
  if (!editKey) return;
  try {
    await sock.sendMessage(chatJid, { text, edit: editKey });
  } catch {
    // Ignore if transport/client does not support message edit
  }
}

function parseChoiceNumber(rawText: string): 1 | 2 | 3 | null {
  const clean = rawText.trim().toLowerCase();
  if (/^(?:pilihan\s*)?1[.)]?$/.test(clean)) return 1;
  if (/^(?:pilihan\s*)?2[.)]?$/.test(clean)) return 2;
  if (/^(?:pilihan\s*)?3[.)]?$/.test(clean)) return 3;
  return null;
}

function formatVideoChoiceMenu(params: {
  cfg: BotConfig;
  hasOriginalAudio: boolean;
  ttlMinutes: number;
  maxDuration: number;
  cropMode: string;
  qualityPreset: string;
}): string {
  return formatVideoChoicePrompt(params);
}

function formatImageChoiceMenu(params: {
  cfg: BotConfig;
  ttlMinutes: number;
  cropMode: string;
  qualityPreset: string;
}): string {
  return formatImageChoicePrompt(params);
}

function checkRateAndConcurrencyLimits(userId: string): { ok: true } | { ok: false; message: string } {
  const cfg = getBotConfig();
  const now = Date.now();
  const lastAt = lastMediaActionByUser.get(userId) || 0;
  const cooldownMs = Math.max(0, cfg.cooldownSeconds) * 1000;
  if (cooldownMs > 0 && now - lastAt < cooldownMs) {
    const waitSec = Math.max(1, Math.ceil((cooldownMs - (now - lastAt)) / 1000));
    return {
      ok: false,
      message: `⏳ Tunggu sebentar ya (${waitSec} detik) sebelum mengirim media berikutnya.`,
    };
  }

  const userActive = countActiveJobsForUser(userId);
  if (userActive >= cfg.maxConcurrentJobsPerUser) {
    return {
      ok: false,
      message: `⏳ Kamu sudah memiliki ${userActive} proses yang sedang berjalan. Tunggu salah satu selesai dulu ya, atau ketik *batal*.`,
    };
  }

  const totalQueue = countTotalQueuedOrActiveJobs();
  if (totalQueue >= cfg.maxQueueSize) {
    return {
      ok: false,
      message: '⏳ Antrean server sedang penuh saat ini. Coba kirim kembali beberapa menit lagi ya.',
    };
  }

  lastMediaActionByUser.set(userId, now);
  return { ok: true };
}

function copyFileToRetryStore(sourcePath: string | null | undefined, prefix: string): string | null {
  if (!sourcePath || !fs.existsSync(sourcePath)) return null;
  try {
    fs.mkdirSync(appConfig.retryMediaDir, { recursive: true });
    const filename = `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.bin`;
    const dest = path.resolve(appConfig.retryMediaDir, filename);
    if (!dest.startsWith(path.resolve(appConfig.retryMediaDir) + path.sep)) return null;
    fs.copyFileSync(sourcePath, dest);
    return dest;
  } catch {
    return null;
  }
}

export async function handleIncomingMessages(sock: WASocket, messages: WAMessage[]): Promise<void> {
  for (const msg of messages) {
    if (!msg.message || msg.key.fromMe) continue;
    const chatJid = msg.key.remoteJid;
    if (!chatJid || isJidBroadcast(chatJid) || isJidNewsletter(chatJid)) continue;
    if (!claimInboundMessageId(msg.key.id)) continue;

    let senderIdentity: SenderIdentity;
    try {
      senderIdentity = await resolveSenderIdentity(msg, sock);
    } catch {
      const rawSender = msg.key.participant || chatJid;
      senderIdentity = {
        chatJid,
        chatType: 'unknown',
        rawSenderJid: rawSender,
        normalizedRawJid: rawSender,
        pnJid: null,
        lidJid: null,
        phone: null,
        addressingMode: msg.key.addressingMode || null,
        canonicalJid: rawSender,
        candidateJids: [rawSender],
        resolutionSource: 'fallback',
      };
    }

    const senderJid = senderIdentity.canonicalJid;
    const pushName = msg.pushName || null;

    try {
      const { user } = upsertUserInteraction({
        jid: senderJid,
        pnJid: senderIdentity.pnJid,
        lidJid: senderIdentity.lidJid,
        phone: senderIdentity.phone,
        pushName,
        incrementUsage: true,
      });

      if (user.status === 'BLOCKED') continue;

      const cfg = getBotConfig();

      // Auto welcome on first interaction (with automatic startinfo announcement notice)
      if (!user.welcomeSent) {
        markWelcomeSent(user.id);
        let welcomeText = renderTemplatePlaceholders(cfg.welcomeMessage, {
          pushName: user.pushName,
          phone: user.phone,
          botName: cfg.botName,
          version: appConfig.appVersion,
        });
        if (!/stopinfo/i.test(welcomeText)) {
          welcomeText = `${welcomeText}\n\n${formatWelcomeNoticeSuffix(cfg)}`;
        }
        await sock.sendMessage(chatJid, { text: welcomeText });
      }

      const rawText = extractTextFromMessage(msg);
      const content = extractMessageContent(msg.message);
      const contentType = content ? getContentType(content) : undefined;
      const isBinaryMedia =
        contentType === 'videoMessage' || contentType === 'imageMessage' || contentType === 'audioMessage';
      const quotedId = getQuotedStanzaId(msg);

      // 1. Check commands on non-media messages (no-prefix, `!`, and `.`)
      if (!isBinaryMedia && rawText.length > 0) {
        const handled = await handleBotCommand({
          sock,
          msg,
          chatJid,
          senderJid,
          senderIdentity,
          user,
          rawText,
          onRetryJob: retryLatestFailedJob,
        });
        if (handled) continue;

        if (isBotIdentityQuestion(rawText)) {
          await sendStatusMsg(sock, chatJid, formatBotIdentityReply(cfg, appConfig.appVersion), msg);
          continue;
        }
      }

      if (cfg.maintenanceMode) {
        await sendStatusMsg(
          sock,
          chatJid,
          `🛠️ *${cfg.botName}* sedang dalam mode pemeliharaan sementara. Silakan coba beberapa saat lagi ya.`,
          msg
        );
        continue;
      }

      // 2. Active interactive dialog states (broadcast confirm, admin remove confirm, bug description)
      const dialogSession = sessionManager.get(senderJid, chatJid);
      if (dialogSession && !isBinaryMedia) {
        const upperText = rawText.toUpperCase();

        if (dialogSession.stage === 'AWAITING_BROADCAST_CONFIRM') {
          if (upperText === 'KONFIRMASI') {
            const broadcastId = dialogSession.payload?.broadcastId || '';
            sessionManager.clear(senderJid, chatJid);
            const res = confirmAndQueueBroadcast(broadcastId);
            await sendStatusMsg(
              sock,
              chatJid,
              res.ok
                ? `📣 Broadcast *${broadcastId}* masuk antrean dan mulai dikirim bertahap.`
                : `❌ ${res.error}`,
              msg
            );
            continue;
          }
          if (upperText === 'BATAL') {
            const broadcastId = dialogSession.payload?.broadcastId || '';
            sessionManager.clear(senderJid, chatJid);
            cancelBroadcast(broadcastId);
            await sendStatusMsg(sock, chatJid, `❎ Broadcast *${broadcastId}* dibatalkan.`, msg);
            continue;
          }
        }

        if (dialogSession.stage === 'AWAITING_ADMIN_REMOVE_CONFIRM') {
          if (upperText === 'KONFIRMASI') {
            const targetPhone = dialogSession.payload?.targetPhone || '';
            sessionManager.clear(senderJid, chatJid);
            const res = removeAdmin({
              phoneOrJid: targetPhone,
              actorJid: senderJid,
              actorPhone: user.phone,
            });
            await sendStatusMsg(
              sock,
              chatJid,
              res.ok ? `✅ Admin *${targetPhone}* telah dihapus.` : `❌ ${res.error}`,
              msg
            );
            continue;
          }
          if (upperText === 'BATAL') {
            sessionManager.clear(senderJid, chatJid);
            await sendStatusMsg(sock, chatJid, '❎ Penghapusan admin dibatalkan.', msg);
            continue;
          }
        }

        if (dialogSession.stage === 'AWAITING_BUG_DESCRIPTION' && rawText.length > 0) {
          sessionManager.clear(senderJid, chatJid);
          const created = await createBugReport({
            userId: user.id,
            reporterPhone: user.phone,
            reporterName: user.pushName,
            description: rawText,
          });
          await sendStatusMsg(
            sock,
            chatJid,
            `✅ Terima kasih! Laporan bug kamu tercatat dengan ID *${created.bugId}* (${created.category}).\nKetik *myreports* untuk memantau statusnya.`,
            msg
          );
          continue;
        }
      }

      // 3. Numeric Choice Reply for Persistent Media Confirmation Session (`1`, `2`, `3`)
      if (!isBinaryMedia && rawText.length > 0) {
        const choice = parseChoiceNumber(rawText);
        if (choice !== null) {
          const choiceSession = sessionManager.findMediaChoiceSession(senderJid, chatJid, quotedId);
          if (choiceSession) {
            await handleUserChoiceSelection({
              sock,
              msg,
              chatJid,
              senderJid,
              user,
              session: choiceSession,
              choice,
            });
            continue;
          }
        }
      }

      // 4. Incoming Audio (Matched against AWAITING_AUDIO session by originalMsgId, promptMsgId, or single active session)
      if (contentType === 'audioMessage') {
        await handleIncomingAudio({
          sock,
          msg,
          chatJid,
          senderJid,
          user,
          quotedId,
        });
        continue;
      }

      // 5. URL Link (TikTok, Direct Media, or Honest Platform Check)
      if (!isBinaryMedia && rawText.length > 0) {
        const urlCandidate = extractFirstUrl(rawText);
        if (urlCandidate) {
          const detectedProvider = providerRegistry.detectProviderForUrl(urlCandidate);
          if (detectedProvider) {
            await handleIncomingUrl({
              sock,
              msg,
              chatJid,
              senderJid,
              user,
              url: urlCandidate,
            });
            continue;
          }
        }
      }

      // 6. Direct Video Input -> Validation + Media Confirmation
      if (contentType === 'videoMessage') {
        await handleIncomingVideo({
          sock,
          msg,
          chatJid,
          senderJid,
          user,
          caption: rawText,
        });
        continue;
      }

      // 7. Direct Image Input -> Validation + Media Confirmation
      if (contentType === 'imageMessage') {
        await handleIncomingImage({
          sock,
          msg,
          chatJid,
          senderJid,
          user,
        });
        continue;
      }
    } catch (err) {
      logger.error({ err: sanitizeErrorMessage(err), chatJid }, 'Error handling incoming WhatsApp message');
    }
  }
}

export async function handleUserChoiceSelection(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  session: MediaSessionRecord;
  choice: 1 | 2 | 3;
}): Promise<void> {
  const { sock, msg, chatJid, session, choice } = params;
  const cfg = getBotConfig();
  const isVideo = session.inputMediaType === 'video' || session.inputMediaType === 'url_video';

  if (isVideo) {
    if (choice === 1) {
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'animated_sticker',
        audioSource: 'none',
        replacementEnabled: false,
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }

    if (choice === 2) {
      if (!session.hasOriginalAudio) {
        await sendStatusMsg(
          sock,
          chatJid,
          '⚠️ Video ini tidak memiliki suara asli.\nBalas *1* untuk *Animated Sticker*, *3* untuk *Sound Sticker + Audio Baru*, atau *batal*.',
          msg
        );
        return;
      }
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_original',
        audioSource: 'original',
        replacementEnabled: false,
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }

    if (choice === 3) {
      const ttlMin = Math.max(1, Math.round(cfg.sessionTtlSeconds / 60));
      const prompt = await sendStatusMsg(
        sock,
        chatJid,
        formatAwaitingAudioPrompt(cfg, 'replace', ttlMin),
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_replace',
        audioSource: 'replacement',
        replacementEnabled: true,
        sessionState: 'AWAITING_AUDIO',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }
  } else {
    // Image session choices
    if (choice === 1) {
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'static_sticker',
        audioSource: 'none',
        replacementEnabled: false,
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }

    if (choice === 2) {
      const ttlMin = Math.max(1, Math.round(cfg.sessionTtlSeconds / 60));
      const prompt = await sendStatusMsg(
        sock,
        chatJid,
        formatAwaitingAudioPrompt(cfg, 'image', ttlMin),
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_image',
        audioSource: 'attached',
        replacementEnabled: false,
        sessionState: 'AWAITING_AUDIO',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }

    await sendStatusMsg(
      sock,
      chatJid,
      'Buat gambar, balas angka *1* (Static Sticker) atau *2* (Sound Sticker) aja ya, atau ketik *batal*.',
      msg
    );
  }
}

async function handleIncomingVideo(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  caption?: string;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, caption } = params;
  const cfg = getBotConfig();
  const content = extractMessageContent(msg.message);
  const fileLength = Number(content?.videoMessage?.fileLength || 0);
  const maxBytes = cfg.maxVideoSizeMb * 1024 * 1024;

  if (fileLength > maxBytes) {
    await sendStatusMsg(
      sock,
      chatJid,
      `❌ Ukuran video terlalu besar. Batas maksimum adalah ${cfg.maxVideoSizeMb} MB.`,
      msg
    );
    return;
  }

  const guard = checkRateAndConcurrencyLimits(user.id);
  if (!guard.ok) {
    await sendStatusMsg(sock, chatJid, guard.message, msg);
    return;
  }

  const ack = await sendStatusMsg(sock, chatJid, '🔎 Menerima dan memeriksa video...', msg);
  try {
    const buffer = await fetchIncomingMediaBuffer(msg, sock);

    if (buffer.length > maxBytes) {
      throw new Error(`Ukuran video melebihi batas ${cfg.maxVideoSizeMb} MB.`);
    }

    const mediaHash = computeBufferHash(buffer);
    const dupCheck = checkDuplicateMediaHash({ userId: user.id, mediaHash });
    if (dupCheck.isDuplicate) {
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        `ℹ️ ${dupCheck.reason} Balas pesan pilihan sebelumnya atau ketik *batal* kalau mau mulai ulang.`
      );
      return;
    }

    const tempVideoPath = resolveConfinedTempPath(
      `sess_vid_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
    );
    fs.writeFileSync(tempVideoPath, buffer);
    const probe = await probeMediaStream(tempVideoPath);
    if (!probe.hasVideo) {
      fs.unlinkSync(tempVideoPath);
      throw new Error('File yang dikirim tidak memiliki stream video yang valid.');
    }

    const settings = getStickerUserSettings(user.id);
    const session = sessionManager.createMediaSession({
      userId: user.id,
      userJid: senderJid,
      chatJid,
      originalMessageId: msg.key.id || null,
      inputMediaType: 'video',
      sourcePlatform: 'whatsapp',
      sessionState: cfg.mediaConfirmationEnabled ? 'AWAITING_MEDIA_CHOICE' : 'QUEUED',
      mediaPath: tempVideoPath,
      hasOriginalAudio: probe.hasAudio,
      cropMode: settings.preferredCrop,
      qualityPreset: settings.preferredQuality,
      mediaSize: buffer.length,
      durationSeconds: probe.durationSeconds,
      mediaHash,
    });

    // Optional inline trim if user added `potong 00:02-00:05` in the video caption
    if (caption && /^potong\s+/i.test(caption)) {
      const trimRes = parseTrimRange(caption.replace(/^potong\s+/i, ''), cfg.maxStickerDuration);
      if (trimRes.ok) {
        sessionManager.updateMediaSession(session.sessionId, {
          trimStart: trimRes.startSeconds,
          trimEnd: trimRes.endSeconds,
        });
      }
    }

    if (!cfg.mediaConfirmationEnabled) {
      const autoMode: SessionSelectedMode =
        cfg.defaultVideoMode === 'sound_sticker_original' && probe.hasAudio
          ? 'sound_sticker_original'
          : 'animated_sticker';
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: autoMode,
        audioSource: autoMode === 'sound_sticker_original' ? 'original' : 'none',
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({
        sock,
        msg,
        chatJid,
        sessionId: session.sessionId,
        existingProgressKey: ack?.key,
      });
      return;
    }

    const menuText = formatVideoChoiceMenu({
      cfg,
      hasOriginalAudio: probe.hasAudio,
      ttlMinutes: Math.max(1, Math.round(cfg.sessionTtlSeconds / 60)),
      maxDuration: cfg.maxStickerDuration,
      cropMode: settings.preferredCrop,
      qualityPreset: settings.preferredQuality,
    });

    await updateProgressMsg(sock, chatJid, ack?.key, menuText);
    const promptMsgId = ack?.key?.id;
    if (promptMsgId) {
      sessionManager.updateMediaSession(session.sessionId, { promptMessageId: promptMsgId });
    } else {
      const promptMsg = await sendStatusMsg(sock, chatJid, menuText, msg);
      if (promptMsg?.key?.id) {
        sessionManager.updateMediaSession(session.sessionId, { promptMessageId: promptMsg.key.id });
      }
    }
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    await sendStatusMsg(sock, chatJid, formatSeriousErrorReply(cfg, errMsg), msg);
  }
}

async function handleIncomingImage(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user } = params;
  const cfg = getBotConfig();
  const content = extractMessageContent(msg.message);
  const fileLength = Number(content?.imageMessage?.fileLength || 0);
  const maxBytes = cfg.maxImageSizeMb * 1024 * 1024;

  if (fileLength > maxBytes) {
    await sendStatusMsg(
      sock,
      chatJid,
      `❌ Ukuran gambar melebihi batas maksimum ${cfg.maxImageSizeMb} MB.`,
      msg
    );
    return;
  }

  const guard = checkRateAndConcurrencyLimits(user.id);
  if (!guard.ok) {
    await sendStatusMsg(sock, chatJid, guard.message, msg);
    return;
  }

  try {
    const buffer = await fetchIncomingMediaBuffer(msg, sock);

    if (buffer.length > maxBytes) {
      throw new Error(`Ukuran gambar melebihi batas ${cfg.maxImageSizeMb} MB.`);
    }

    const mediaHash = computeBufferHash(buffer);
    const dupCheck = checkDuplicateMediaHash({ userId: user.id, mediaHash });
    if (dupCheck.isDuplicate) {
      await sendStatusMsg(
        sock,
        chatJid,
        `ℹ️ ${dupCheck.reason} Balas pesan pilihan sebelumnya atau ketik *batal* kalau mau mulai ulang.`,
        msg
      );
      return;
    }

    const tempImgPath = resolveConfinedTempPath(
      `sess_img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
    );
    fs.writeFileSync(tempImgPath, buffer);
    const settings = getStickerUserSettings(user.id);

    const session = sessionManager.createMediaSession({
      userId: user.id,
      userJid: senderJid,
      chatJid,
      originalMessageId: msg.key.id || null,
      inputMediaType: 'image',
      sourcePlatform: 'whatsapp',
      sessionState: cfg.mediaConfirmationEnabled ? 'AWAITING_MEDIA_CHOICE' : 'QUEUED',
      mediaPath: tempImgPath,
      hasOriginalAudio: false,
      cropMode: settings.preferredCrop,
      qualityPreset: settings.preferredQuality,
      mediaSize: buffer.length,
      mediaHash,
    });

    if (!cfg.mediaConfirmationEnabled) {
      const autoMode: SessionSelectedMode =
        cfg.defaultImageMode === 'sound_sticker_image' ? 'sound_sticker_image' : 'static_sticker';
      if (autoMode === 'static_sticker') {
        sessionManager.updateMediaSession(session.sessionId, {
          selectedMode: 'static_sticker',
          sessionState: 'QUEUED',
        });
        await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
        return;
      }
      const promptMsg = await sendStatusMsg(
        sock,
        chatJid,
        formatAwaitingAudioPrompt(cfg, 'image', Math.max(1, Math.round(cfg.sessionTtlSeconds / 60))),
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_image',
        audioSource: 'attached',
        sessionState: 'AWAITING_AUDIO',
        promptMessageId: promptMsg?.key?.id || null,
      });
      return;
    }

    const menuText = formatImageChoiceMenu({
      cfg,
      ttlMinutes: Math.max(1, Math.round(cfg.sessionTtlSeconds / 60)),
      cropMode: settings.preferredCrop,
      qualityPreset: settings.preferredQuality,
    });
    const promptMsg = await sendStatusMsg(sock, chatJid, menuText, msg);
    if (promptMsg?.key?.id) {
      sessionManager.updateMediaSession(session.sessionId, { promptMessageId: promptMsg.key.id });
    }
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    await sendStatusMsg(sock, chatJid, formatSeriousErrorReply(cfg, errMsg), msg);
  }
}

async function handleIncomingAudio(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  quotedId: string | null;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, quotedId } = params;
  const cfg = getBotConfig();

  const lookup = sessionManager.findMatchingAudioSession({
    userJid: senderJid,
    chatJid,
    quotedStanzaId: quotedId,
  });

  if (lookup.ambiguous.length > 1) {
    const list = lookup.ambiguous
      .map((s, idx) => `${idx + 1}. ${s.inputMediaType === 'image' ? 'Gambar' : 'Video'} (${s.sessionId})`)
      .join('\n');
    await sendStatusMsg(
      sock,
      chatJid,
      `🎵 Kamu memiliki ${lookup.ambiguous.length} media yang sedang menunggu audio:\n${list}\n\nSilakan *balas (reply)* langsung ke salah satu video/gambar atau pesan pilihan bot untuk memasangkan audio ini ya.`,
      msg
    );
    return;
  }

  if (!lookup.match) {
    // Check if user has a media awaiting initial 1/2/3 selection first
    const choiceSession = sessionManager.findMediaChoiceSession(senderJid, chatJid, quotedId);
    if (choiceSession) {
      const hint =
        choiceSession.inputMediaType === 'image' || choiceSession.inputMediaType === 'url_image'
          ? '2'
          : '3';
      await sendStatusMsg(
        sock,
        chatJid,
        `ℹ️ Media kamu masih menunggu pilihan mode stiker. Balas angka *${hint}* terlebih dahulu untuk masuk mode tambah/ganti audio, lalu kirim audionya ya.`,
        msg
      );
      return;
    }

    await sendStatusMsg(sock, chatJid, NO_PENDING_MEDIA_AUDIO_REPLY, msg);
    return;
  }

  const session = lookup.match;
  if (!session.mediaPath || !fs.existsSync(session.mediaPath)) {
    sessionManager.cancelSessionById(session.sessionId, 'EXPIRED');
    await sendStatusMsg(
      sock,
      chatJid,
      '⏰ Sesi media sebelumnya sudah kedaluwarsa. Kirim ulang video atau gambar terlebih dahulu ya.',
      msg
    );
    return;
  }

  const maxBytes = cfg.maxAudioSizeMb * 1024 * 1024;
  const audioBuffer = await fetchIncomingMediaBuffer(msg, sock);

  const check = await validateAudioBufferInput(audioBuffer, {
    maxBytes,
    maxDurationSeconds: cfg.maxStickerDuration,
  });
  if (!check.valid) {
    // Keep AWAITING_AUDIO alive & refresh TTL so user can retry with valid audio
    sessionManager.updateMediaSession(session.sessionId, { refreshTtl: true });
    await sendStatusMsg(sock, chatJid, `❌ Audio tidak valid: ${check.error}`, msg);
    return;
  }

  const tempAudioPath = resolveConfinedTempPath(
    `sess_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
  );
  fs.writeFileSync(tempAudioPath, audioBuffer);

  sessionManager.updateMediaSession(session.sessionId, {
    audioPath: tempAudioPath,
    audioSource: session.replacementEnabled ? 'replacement' : 'attached',
    sessionState: 'QUEUED',
  });

  await executeMediaSessionJob({
    sock,
    msg,
    chatJid,
    sessionId: session.sessionId,
  });
}

async function handleIncomingUrl(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  url: string;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, url } = params;
  const cfg = getBotConfig();

  const guard = checkRateAndConcurrencyLimits(user.id);
  if (!guard.ok) {
    await sendStatusMsg(sock, chatJid, guard.message, msg);
    return;
  }

  const ack = await sendStatusMsg(sock, chatJid, '🔎 Mendeteksi dan memeriksa link media...', msg);
  const outcome = await providerRegistry.resolveUrl(url);

  if (!outcome.ok || !outcome.media) {
    await updateProgressMsg(
      sock,
      chatJid,
      ack?.key,
      outcome.reason ||
        'Maaf, sumber link ini belum mendukung pengambilan video secara langsung. Kamu bisa mengirimkan file video aslinya melalui WhatsApp.'
    );
    if (!ack?.key) {
      await sendStatusMsg(
        sock,
        chatJid,
        outcome.reason ||
          'Maaf, sumber link ini belum mendukung pengambilan video secara langsung. Kamu bisa mengirimkan file video aslinya melalui WhatsApp.',
        msg
      );
    }
    return;
  }

  try {
    const media = outcome.media;
    const settings = getStickerUserSettings(user.id);

    if (media.mediaKind === 'image' && media.imageBuffer) {
      const tempImgPath = resolveConfinedTempPath(
        `url_img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
      );
      fs.writeFileSync(tempImgPath, media.imageBuffer);

      const session = sessionManager.createMediaSession({
        userId: user.id,
        userJid: senderJid,
        chatJid,
        originalMessageId: msg.key.id || null,
        inputMediaType: 'url_image',
        sourcePlatform: media.provider,
        sourceUrl: url,
        sessionState: cfg.mediaConfirmationEnabled ? 'AWAITING_MEDIA_CHOICE' : 'QUEUED',
        mediaPath: tempImgPath,
        hasOriginalAudio: false,
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
        mediaSize: media.imageBuffer.length,
      });

      if (!cfg.mediaConfirmationEnabled) {
        sessionManager.updateMediaSession(session.sessionId, {
          selectedMode: 'static_sticker',
          sessionState: 'QUEUED',
        });
        await executeMediaSessionJob({
          sock,
          msg,
          chatJid,
          sessionId: session.sessionId,
          existingProgressKey: ack?.key,
        });
        return;
      }

      const menuText = formatImageChoiceMenu({
        cfg,
        ttlMinutes: Math.max(1, Math.round(cfg.sessionTtlSeconds / 60)),
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
      });
      await updateProgressMsg(sock, chatJid, ack?.key, menuText);
      if (ack?.key?.id) {
        sessionManager.updateMediaSession(session.sessionId, { promptMessageId: ack.key.id });
      }
      return;
    }

    if (media.videoBuffer) {
      const tempVidPath = resolveConfinedTempPath(
        `url_vid_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
      );
      fs.writeFileSync(tempVidPath, media.videoBuffer);
      const probe = await probeMediaStream(tempVidPath);
      const hasAudio = Boolean(probe.hasAudio || media.audioBuffer);

      const session = sessionManager.createMediaSession({
        userId: user.id,
        userJid: senderJid,
        chatJid,
        originalMessageId: msg.key.id || null,
        inputMediaType: 'url_video',
        sourcePlatform: media.provider,
        sourceUrl: url,
        sessionState: cfg.mediaConfirmationEnabled ? 'AWAITING_MEDIA_CHOICE' : 'QUEUED',
        mediaPath: tempVidPath,
        hasOriginalAudio: hasAudio,
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
        mediaSize: media.videoBuffer.length,
        durationSeconds: probe.durationSeconds,
      });

      // If TikTok delivered separate audio stream and container had none, attach it temporarily
      if (media.audioBuffer && !probe.hasAudio) {
        const tempAud = resolveConfinedTempPath(
          `url_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
        );
        fs.writeFileSync(tempAud, media.audioBuffer);
        sessionManager.updateMediaSession(session.sessionId, {
          audioPath: tempAud,
          audioSource: 'original',
        });
      }

      if (!cfg.mediaConfirmationEnabled) {
        const autoMode: SessionSelectedMode =
          cfg.defaultVideoMode === 'sound_sticker_original' && hasAudio ? 'sound_sticker_original' : 'animated_sticker';
        sessionManager.updateMediaSession(session.sessionId, {
          selectedMode: autoMode,
          audioSource: autoMode === 'sound_sticker_original' ? 'original' : 'none',
          sessionState: 'QUEUED',
        });
        await executeMediaSessionJob({
          sock,
          msg,
          chatJid,
          sessionId: session.sessionId,
          existingProgressKey: ack?.key,
        });
        return;
      }

      const menuText = formatVideoChoiceMenu({
        cfg,
        hasOriginalAudio: hasAudio,
        ttlMinutes: Math.max(1, Math.round(cfg.sessionTtlSeconds / 60)),
        maxDuration: cfg.maxStickerDuration,
        cropMode: settings.preferredCrop,
        qualityPreset: settings.preferredQuality,
      });
      await updateProgressMsg(sock, chatJid, ack?.key, menuText);
      if (ack?.key?.id) {
        sessionManager.updateMediaSession(session.sessionId, { promptMessageId: ack.key.id });
      }
    }
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    await sendStatusMsg(sock, chatJid, `❌ Gagal menyiapkan media dari link: ${errMsg}`, msg);
  }
}

export async function executeMediaSessionJob(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  sessionId: string;
  existingProgressKey?: WAMessageKey;
}): Promise<boolean> {
  const { sock, msg, chatJid, sessionId, existingProgressKey } = params;
  const session = sessionManager.getMediaSessionById(sessionId);
  if (!session || !session.mediaPath || !fs.existsSync(session.mediaPath)) {
    await sendStatusMsg(sock, chatJid, '⏰ Media sesi sudah kedaluwarsa atau tidak tersedia. Kirim ulang ya.', msg);
    return false;
  }

  const cfg = getBotConfig();
  const startedAt = Date.now();
  const mode = session.selectedMode || 'animated_sticker';
  const isSound =
    mode === 'sound_sticker_original' || mode === 'sound_sticker_replace' || mode === 'sound_sticker_image';
  const trimRange =
    session.trimStart != null && session.trimEnd != null ? `${session.trimStart}-${session.trimEnd}` : null;

  const jobInputType =
    session.sourcePlatform === 'tiktok'
      ? 'tiktok'
      : mode === 'sound_sticker_replace'
        ? 'video_audio'
        : mode === 'sound_sticker_image'
          ? 'image_audio'
          : session.inputMediaType === 'image' || session.inputMediaType === 'url_image'
            ? 'image'
            : 'video';

  const jobOutputType =
    mode === 'static_sticker' ? 'static_sticker' : mode === 'animated_sticker' ? 'animated_sticker' : 'sound_sticker';

  const mediaBuffer = fs.readFileSync(session.mediaPath);
  const mediaHash = computeBufferHash(mediaBuffer);

  const job = createStickerJob({
    sessionId: session.sessionId,
    userId: session.userId,
    inputType: jobInputType,
    sourceType: session.sourceUrl ? `${session.sourcePlatform}_url` : `whatsapp_${session.inputMediaType}`,
    sourcePlatform: session.sourcePlatform,
    outputType: jobOutputType,
    audioMode: session.audioSource,
    soundEnabled: isSound,
    inputFileSize: session.mediaSize,
    status: 'QUEUED',
    trimRange,
    cropMode: session.cropMode,
    qualityPreset: session.qualityPreset,
    mediaHash,
  });

  const controller = new AbortController();
  sessionManager.registerAbortController(session.sessionId, controller);
  sessionManager.updateMediaSession(session.sessionId, {
    sessionState: 'QUEUED',
    jobId: job.jobId,
  });

  const seed = job.jobId.charCodeAt(job.jobId.length - 1);
  let progressKey = existingProgressKey;
  if (!progressKey) {
    const initialMsg = await sendStatusMsg(sock, chatJid, formatProcessingText(cfg, 'received', seed), msg);
    progressKey = initialMsg?.key;
  } else {
    await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'received', seed));
  }

  try {
    return await jobQueueService.enqueue(async () => {
      updateJobStageStatus(job.jobId, 'PROCESSING');
      sessionManager.updateMediaSession(session.sessionId, { sessionState: 'PROCESSING' });

      const audioBuffer =
        session.audioPath && fs.existsSync(session.audioPath) ? fs.readFileSync(session.audioPath) : undefined;

      if (controller.signal.aborted) {
        throw new Error('Proses dibatalkan oleh pengguna.');
      }

      if (mode === 'static_sticker') {
        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'webp', seed));
        const staticRes = await imageToWebpSticker(mediaBuffer, {
          packName: cfg.botName,
          cropMode: session.cropMode,
          qualityPreset: session.qualityPreset,
        });

        updateJobStageStatus(job.jobId, 'SENDING');
        sessionManager.updateMediaSession(session.sessionId, { sessionState: 'SENDING' });
        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'sending', seed));
        await sock.sendMessage(chatJid, { sticker: staticRes.webpBuffer }, { quoted: msg });

        const previewPath = saveStickerPreview(job.jobId, staticRes.webpBuffer);
        completeStickerJob({
          jobId: job.jobId,
          status: 'SUCCESS',
          outputType: 'static_sticker',
          audioMode: 'none',
          soundMode: 'none',
          outputFileSize: staticRes.sizeBytes,
          dimensions: '512x512',
          processingTimeMs: Date.now() - startedAt,
          previewPath,
        });

        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'doneStatic', seed));
        sessionManager.updateMediaSession(session.sessionId, { sessionState: 'COMPLETED' });
        return true;
      }

      if (mode === 'animated_sticker') {
        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'webp', seed));
        const videoRes = await videoToAnimatedWebp(mediaBuffer, {
          durationSeconds: cfg.maxStickerDuration,
          trimStartSeconds: session.trimStart,
          trimEndSeconds: session.trimEnd,
          cropMode: session.cropMode,
          qualityPreset: session.qualityPreset,
          packName: cfg.botName,
          maxBytes: appConfig.soundStickerWebpMaxBytes,
        });

        updateJobStageStatus(job.jobId, 'SENDING');
        sessionManager.updateMediaSession(session.sessionId, { sessionState: 'SENDING' });
        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'sending', seed));
        await sock.sendMessage(chatJid, { sticker: videoRes.webpBuffer }, { quoted: msg });

        const previewPath = saveStickerPreview(job.jobId, videoRes.webpBuffer);
        completeStickerJob({
          jobId: job.jobId,
          status: 'SUCCESS',
          outputType: 'animated_sticker',
          audioMode: 'none',
          soundMode: 'none',
          outputFileSize: videoRes.sizeBytes,
          dimensions: `${videoRes.width}x${videoRes.height}`,
          durationSeconds: videoRes.durationSeconds,
          processingTimeMs: Date.now() - startedAt,
          previewPath,
        });

        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'doneAnimated', seed));
        sessionManager.updateMediaSession(session.sessionId, { sessionState: 'COMPLETED' });
        return true;
      }

      // Native Sound Sticker Path (Original video audio, Replacement video audio, or Image + Audio)
      const soundInputType =
        mode === 'sound_sticker_image'
          ? 'image_audio'
          : mode === 'sound_sticker_replace'
            ? 'video_audio'
            : session.sourcePlatform === 'tiktok'
              ? 'tiktok'
              : 'video';

      const ok = await processAndSendSoundSticker({
        sock,
        chatJid,
        senderJid: session.userJid,
        userId: session.userId,
        job,
        startedAt,
        inputType: soundInputType,
        mediaBuffer,
        audioBuffer,
        replaceAudio: mode === 'sound_sticker_replace' || session.replacementEnabled,
        audioMode: session.audioSource,
        quoted: msg,
        botName: cfg.botName,
        soundStickersEnabled: cfg.soundStickersEnabled,
        allowFallback: cfg.soundStickerAllowFallback,
        nativeOnly: cfg.soundStickerNativeOnly,
        maxDurationSeconds: cfg.maxStickerDuration,
        trimStartSeconds: session.trimStart,
        trimEndSeconds: session.trimEnd,
        cropMode: session.cropMode,
        qualityPreset: session.qualityPreset,
        suppressFailureChatNotice: true,
        onStage: async (stage) => {
          if (stage === 'ENCODING_WEBP') {
            await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'webp', seed));
          } else if (stage === 'ENCODING_AUDIO') {
            await updateProgressMsg(
              sock,
              chatJid,
              progressKey,
              formatProcessingText(cfg, mode === 'sound_sticker_replace' ? 'audioReplace' : 'audio', seed)
            );
          } else if (stage === 'UPLOADING') {
            sessionManager.updateMediaSession(session.sessionId, { sessionState: 'UPLOADING' });
            await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'uploading', seed));
          } else if (stage === 'SENDING') {
            sessionManager.updateMediaSession(session.sessionId, { sessionState: 'SENDING' });
            await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'sending', seed));
          }
        },
      });

      if (ok) {
        await updateProgressMsg(sock, chatJid, progressKey, formatProcessingText(cfg, 'doneSound', seed));
        sessionManager.updateMediaSession(session.sessionId, { sessionState: 'COMPLETED' });
        return true;
      }

      // Native send failed — preserve media copy for `ulangi` retry
      const retryMedia = copyFileToRetryStore(session.mediaPath, `retry_m_${job.jobId}`);
      const retryAudio = copyFileToRetryStore(session.audioPath, `retry_a_${job.jobId}`);
      attachRetryMediaToJob(job.jobId, retryMedia, retryAudio);
      sessionManager.updateMediaSession(session.sessionId, { sessionState: 'FAILED' });
      await updateProgressMsg(
        sock,
        chatJid,
        progressKey,
        formatSeriousErrorReply(
          cfg,
          'pengiriman Sound Sticker native gagal dan tidak dikirim sebagai stiker biasa.',
          true
        )
      );
      return false;
    }, controller.signal);
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    const isCancelled = controller.signal.aborted;
    const retryMedia = isCancelled ? null : copyFileToRetryStore(session.mediaPath, `retry_m_${job.jobId}`);
    const retryAudio = isCancelled ? null : copyFileToRetryStore(session.audioPath, `retry_a_${job.jobId}`);
    attachRetryMediaToJob(job.jobId, retryMedia, retryAudio);

    completeStickerJob({
      jobId: job.jobId,
      status: isCancelled ? 'CANCELLED' : 'FAILED',
      processingTimeMs: Date.now() - startedAt,
      errorCode: isCancelled ? 'JOB_CANCELLED' : 'PROCESS_FAILED',
      errorMessage: errMsg,
    });

    sessionManager.updateMediaSession(session.sessionId, {
      sessionState: isCancelled ? 'CANCELLED' : 'FAILED',
    });

    await updateProgressMsg(
      sock,
      chatJid,
      progressKey,
      isCancelled ? '❎ Proses dibatalkan.' : formatSeriousErrorReply(cfg, errMsg, true)
    );
    return false;
  } finally {
    sessionManager.clearAbortController(session.sessionId);
  }
}

export async function retryLatestFailedJob(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
}): Promise<boolean> {
  const { sock, msg, chatJid, senderJid, user } = params;
  const retryable = getRetryableFailedJobForUser(user.id);
  if (!retryable) {
    return false;
  }

  const { job, retryMediaPath, retryAudioPath } = retryable;
  let trimStart: number | null = null;
  let trimEnd: number | null = null;
  if (job.trimRange) {
    const [a, b] = job.trimRange.split('-').map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) {
      trimStart = a;
      trimEnd = b;
    }
  }

  const tempMediaCopy = resolveConfinedTempPath(
    `retry_exec_m_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.bin`
  );
  fs.copyFileSync(retryMediaPath, tempMediaCopy);

  let tempAudioCopy: string | null = null;
  if (retryAudioPath && fs.existsSync(retryAudioPath)) {
    tempAudioCopy = resolveConfinedTempPath(
      `retry_exec_a_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.bin`
    );
    fs.copyFileSync(retryAudioPath, tempAudioCopy);
  }

  const selectedMode: SessionSelectedMode =
    job.outputType === 'static_sticker'
      ? 'static_sticker'
      : job.outputType === 'animated_sticker'
        ? 'animated_sticker'
        : job.inputType === 'image_audio'
          ? 'sound_sticker_image'
          : job.audioMode === 'replacement' || job.inputType === 'video_audio'
            ? 'sound_sticker_replace'
            : 'sound_sticker_original';

  const session = sessionManager.createMediaSession({
    userId: user.id,
    userJid: senderJid,
    chatJid,
    inputMediaType:
      job.inputType === 'image' || job.inputType === 'image_audio' ? 'image' : 'video',
    sourcePlatform: job.sourcePlatform || 'whatsapp',
    sessionState: 'QUEUED',
    selectedMode,
    mediaPath: tempMediaCopy,
    hasOriginalAudio: job.audioMode === 'original',
    cropMode: job.cropMode || 'FIT',
    qualityPreset: job.qualityPreset || 'BALANCED',
    mediaSize: job.inputFileSize,
  });

  sessionManager.updateMediaSession(session.sessionId, {
    audioPath: tempAudioCopy,
    audioSource: job.audioMode || 'none',
    replacementEnabled: selectedMode === 'sound_sticker_replace',
    trimStart,
    trimEnd,
    selectedMode,
    sessionState: 'QUEUED',
  });

  await executeMediaSessionJob({
    sock,
    msg,
    chatJid,
    sessionId: session.sessionId,
  });
  return true;
}
