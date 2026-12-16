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
  extractAudioFromVideo,
  generateAudioPreviewOpus,
  generateImageStickerPreview,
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
  getSoundFavoriteByIdentifier,
  getStickerUserSettings,
  listSoundFavorites,
  markWelcomeSent,
  updateJobStageStatus,
  upsertUserInteraction,
} from '../services/userService';
import { providerRegistry } from '../../services/providers/provider.registry';
import { processAndSendSoundSticker } from '../../services/soundSticker/soundSticker.service';
import type { BotConfig, MediaSessionRecord, SessionSelectedMode, UserRecord } from '../../shared/types';
import { resolveSenderIdentity, type SenderIdentity } from './senderIdentity';
import {
  formatAudioEditMenu,
  formatAwaitingAudioPrompt,
  formatBotIdentityReply,
  formatImageChoicePrompt,
  formatProcessingText,
  formatSeriousErrorReply,
  formatStudioPreviewSummary,
  formatStudioSourcePrompt,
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

function parseChoiceNumber(rawText: string): 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | null {
  const clean = rawText.trim().toLowerCase();
  const match = clean.match(/^(?:pilihan\s*)?([1-8])[.)]?$/);
  if (!match) return null;
  return Number.parseInt(match[1], 10) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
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
  inStudioMode?: boolean;
}): string {
  return formatImageChoicePrompt(params);
}

function isStudioAudioState(state: MediaSessionRecord['sessionState']): boolean {
  return state === 'STUDIO_SOURCE_CHOICE' || state === 'STUDIO_AWAITING_MEDIA';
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

async function attachAudioToAwaitingSession(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  session: MediaSessionRecord;
  tempAudioPath: string;
  audioSource: MediaSessionRecord['audioSource'];
  durationSeconds?: number | null;
}): Promise<void> {
  const { sock, msg, chatJid, session, tempAudioPath, audioSource, durationSeconds } = params;
  const cfg = getBotConfig();

  if (isStudioAudioState(session.sessionState)) {
    const prompt = await sendStatusMsg(
      sock,
      chatJid,
      formatAudioEditMenu(
        cfg,
        session.audioEditSettings,
        session.cropMode,
        session.qualityPreset,
        durationSeconds ?? session.durationSeconds
      ),
      msg
    );
    sessionManager.updateMediaSession(session.sessionId, {
      audioPath: tempAudioPath,
      audioSource,
      durationSeconds: durationSeconds ?? session.durationSeconds,
      sessionState: 'STUDIO_AUDIO_EDIT',
      studioStep: 'AUDIO_EDIT',
      promptMessageId: prompt?.key?.id || session.promptMessageId,
      refreshTtl: true,
    });
    return;
  }

  const nextAudioSource =
    session.selectedMode === 'sound_sticker_mix'
      ? 'mix'
      : session.replacementEnabled
        ? 'replacement'
        : audioSource;

  sessionManager.updateMediaSession(session.sessionId, {
    audioPath: tempAudioPath,
    audioSource: nextAudioSource,
    sessionState: 'QUEUED',
  });

  await executeMediaSessionJob({
    sock,
    msg,
    chatJid,
    sessionId: session.sessionId,
  });
}

export async function runStudioPreview(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  session: MediaSessionRecord;
}): Promise<boolean> {
  const { sock, msg, chatJid, user, session } = params;
  const cfg = getBotConfig();

  if (!session.mediaPath || !fs.existsSync(session.mediaPath)) {
    await sendStatusMsg(sock, chatJid, 'ℹ️ Gambar Studio belum tersedia. Kirim fotonya dulu ya.', msg);
    return false;
  }
  if (!session.audioPath || !fs.existsSync(session.audioPath)) {
    await sendStatusMsg(sock, chatJid, 'ℹ️ Audio Studio belum siap. Kirim file audio, voice note, video, atau link dulu.', msg);
    return false;
  }

  try {
    const mediaBuffer = fs.readFileSync(session.mediaPath);
    const audioBuffer = fs.readFileSync(session.audioPath);
    const [imgPreview, audioPreview] = await Promise.all([
      generateImageStickerPreview(mediaBuffer, session.cropMode),
      generateAudioPreviewOpus(audioBuffer, session.audioEditSettings, cfg.maxStickerDuration),
    ]);

    const favCount = listSoundFavorites(user.id).length;
    const summaryText = formatStudioPreviewSummary(cfg, session, favCount);
    const summaryMsg = await sendStatusMsg(sock, chatJid, summaryText, msg);

    await sock.sendMessage(chatJid, { sticker: imgPreview.webpBuffer }, { quoted: msg });
    await sock.sendMessage(
      chatJid,
      { audio: audioPreview.opusBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { quoted: msg }
    );

    sessionManager.updateMediaSession(session.sessionId, {
      sessionState: 'STUDIO_PREVIEW',
      studioStep: 'PREVIEW',
      durationSeconds: audioPreview.durationSeconds,
      promptMessageId: summaryMsg?.key?.id || session.promptMessageId,
      refreshTtl: true,
    });
    return true;
  } catch (err) {
    await sendStatusMsg(
      sock,
      chatJid,
      `❌ Gagal membuat preview Studio: ${sanitizeErrorMessage(err)}`,
      msg
    );
    return false;
  }
}

export async function runStudioExecute(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  session: MediaSessionRecord;
}): Promise<boolean> {
  const { sock, msg, chatJid, session } = params;
  if (!session.mediaPath || !fs.existsSync(session.mediaPath) || !session.audioPath || !fs.existsSync(session.audioPath)) {
    await sendStatusMsg(sock, chatJid, 'ℹ️ Gambar atau audio Studio tidak ditemukan / kedaluwarsa.', msg);
    return false;
  }

  sessionManager.updateMediaSession(session.sessionId, {
    selectedMode: 'sound_sticker_image',
    sessionState: 'QUEUED',
    studioStep: null,
  });

  return executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
}

export async function runBatchExecute(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  session: MediaSessionRecord;
}): Promise<boolean> {
  const { sock, msg, chatJid, user, session } = params;
  const cfg = getBotConfig();
  const items = session.batchItems.filter((item) => item.mediaPath && fs.existsSync(item.mediaPath));

  if (items.length === 0) {
    await sendStatusMsg(sock, chatJid, 'ℹ️ Tidak ada file gambar valid di sesi batch ini.', msg);
    return false;
  }

  await sendStatusMsg(
    sock,
    chatJid,
    `📦 Memproses *${items.length}* stiker dalam antrean batch... Tunggu sebentar ya.`,
    msg
  );

  sessionManager.updateMediaSession(session.sessionId, { sessionState: 'PROCESSING' });
  let successCount = 0;

  for (const item of items) {
    const itemStart = Date.now();
    const imgBuf = fs.readFileSync(item.mediaPath);
    const job = createStickerJob({
      sessionId: session.sessionId,
      userId: user.id,
      inputType: 'image',
      sourceType: 'whatsapp_batch',
      sourcePlatform: 'whatsapp',
      outputType: 'static_sticker',
      audioMode: 'none',
      soundEnabled: false,
      inputFileSize: imgBuf.length,
      status: 'QUEUED',
      cropMode: session.cropMode,
      qualityPreset: session.qualityPreset,
      mediaHash: computeBufferHash(imgBuf),
    });

    try {
      await jobQueueService.enqueue(async () => {
        updateJobStageStatus(job.jobId, 'PROCESSING');
        const staticRes = await imageToWebpSticker(imgBuf, {
          packName: cfg.botName,
          cropMode: session.cropMode,
          qualityPreset: session.qualityPreset,
        });
        updateJobStageStatus(job.jobId, 'SENDING');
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
          processingTimeMs: Date.now() - itemStart,
          previewPath,
        });
        successCount++;
      });
    } catch (err) {
      completeStickerJob({
        jobId: job.jobId,
        status: 'FAILED',
        processingTimeMs: Date.now() - itemStart,
        errorCode: 'BATCH_ITEM_FAILED',
        errorMessage: sanitizeErrorMessage(err),
      });
    }
  }

  sessionManager.updateMediaSession(session.sessionId, { sessionState: 'COMPLETED' });
  await sendStatusMsg(
    sock,
    chatJid,
    `✅ Batch selesai! *${successCount}/${items.length}* stiker berhasil dibuat dan dikirim.`,
    msg
  );
  return successCount > 0;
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
          onStudioPreview: runStudioPreview,
          onStudioExecute: runStudioExecute,
          onBatchExecute: runBatchExecute,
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

      // 2B. Select saved Sound Favorite via `fav <no/nama>` in active audio/studio session
      if (!isBinaryMedia && rawText.length > 0) {
        const favMatch = rawText.match(/^(?:fav|favorit)\s+(.+)$/i);
        if (favMatch) {
          const awaiting = sessionManager.findMatchingAudioSession({
            userJid: senderJid,
            chatJid,
            quotedStanzaId: quotedId,
          });
          if (awaiting.match) {
            const fav = getSoundFavoriteByIdentifier(user.id, favMatch[1].trim());
            if (!fav || !fs.existsSync(fav.filePath)) {
              await sendStatusMsg(
                sock,
                chatJid,
                `ℹ️ Sound Favorite "${favMatch[1].trim()}" tidak ditemukan. Ketik *soundlist* untuk melihat daftar favoritmu.`,
                msg
              );
              continue;
            }
            const tempFavAudio = resolveConfinedTempPath(
              `sess_fav_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.ogg`
            );
            fs.copyFileSync(fav.filePath, tempFavAudio);
            await attachAudioToAwaitingSession({
              sock,
              msg,
              chatJid,
              session: awaiting.match,
              tempAudioPath: tempFavAudio,
              audioSource: 'favorite',
              durationSeconds: fav.durationSeconds,
            });
            continue;
          }
        }
      }

      // 3. Numeric Choice Reply for Persistent Media Confirmation & Studio Sessions (`1`..`8`)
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

      // 4. Incoming Audio (Matched against AWAITING_AUDIO / STUDIO_SOURCE_CHOICE / STUDIO_AWAITING_MEDIA)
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

      // 5. URL Link (Multi-platform provider or audio extraction for Studio/AWAITING_AUDIO)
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
              quotedId,
            });
            continue;
          }
        }
      }

      // 6. Direct Video Input -> Studio audio extraction OR Video 5-Mode Confirmation
      if (contentType === 'videoMessage') {
        await handleIncomingVideo({
          sock,
          msg,
          chatJid,
          senderJid,
          user,
          caption: rawText,
          quotedId,
        });
        continue;
      }

      // 7. Direct Image Input -> Batch / Studio Image Replace / Media Confirmation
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
  choice: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, session, choice } = params;
  const cfg = getBotConfig();
  const ttlMin = Math.max(1, Math.round(cfg.sessionTtlSeconds / 60));

  // Studio Step 1: Image Choice (1. Stiker biasa, 2. Stiker + Sound, 3. Batal)
  if (session.sessionState === 'STUDIO_IMAGE_CHOICE') {
    if (!session.mediaPath || !fs.existsSync(session.mediaPath)) {
      await sendStatusMsg(sock, chatJid, '🖼️ Kirim foto atau gambar terlebih dahulu ke sesi Studio ya, atau ketik *batal*.', msg);
      return;
    }
    if (choice === 1) {
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'static_sticker',
        audioSource: 'none',
        replacementEnabled: false,
        sessionState: 'QUEUED',
        studioStep: null,
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }
    if (choice === 2) {
      const favs = listSoundFavorites(user.id);
      const prompt = await sendStatusMsg(sock, chatJid, formatStudioSourcePrompt(cfg, favs, ttlMin), msg);
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_image',
        audioSource: 'attached',
        sessionState: 'STUDIO_SOURCE_CHOICE',
        studioStep: 'SOURCE_CHOICE',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }
    if (choice === 3) {
      sessionManager.cancelSessionById(session.sessionId, 'CANCELLED');
      await sendStatusMsg(sock, chatJid, '❎ Sesi Image + Sound Studio dibatalkan.', msg);
      return;
    }
    await sendStatusMsg(sock, chatJid, 'Balas *1* (Stiker biasa), *2* (Stiker + Sound), atau *3* (Batal).', msg);
    return;
  }

  // Studio Step 2: Source Choice (1..7, 8=Batal)
  if (session.sessionState === 'STUDIO_SOURCE_CHOICE') {
    if (choice === 8) {
      sessionManager.cancelSessionById(session.sessionId, 'CANCELLED');
      await sendStatusMsg(sock, chatJid, '❎ Sesi Image + Sound Studio dibatalkan.', msg);
      return;
    }

    const sourcePrompts: Record<number, string> = {
      1: '🎵 Sip! Kirim *file audio* (MP3/OGG/WAV/M4A) sekarang ya.',
      2: '🎙️ Sip! Rekam dan kirim *voice note* kamu sekarang ya.',
      3: '🎬 Sip! Kirim *video* ke sini, nanti suaranya otomatis aku ekstrak untuk stiker fotomu.',
      4: '🔗 Sip! Kirim *link video TikTok* ke sini ya, suaranya otomatis aku ambil buat stikermu.',
      5: '🔗 Sip! Kirim *link Instagram* publik ke sini ya.',
      6: '🔗 Sip! Kirim *link YouTube* publik ke sini ya.',
      7: '🔗 Sip! Kirim *link media/audio/video* lainnya ke sini ya.',
    };
    const promptText = sourcePrompts[choice];
    if (!promptText) {
      await sendStatusMsg(sock, chatJid, 'Balas angka *1* sampai *8*, atau langsung kirim audio/video/link ke sini.', msg);
      return;
    }

    const favs = listSoundFavorites(user.id);
    const favHint = favs.length > 0 ? `\nAtau ketik *fav 1* (lihat daftar: *soundlist*).` : '';
    const prompt = await sendStatusMsg(sock, chatJid, `${promptText}${favHint}\n_Berlaku ${ttlMin} menit._`, msg);
    sessionManager.updateMediaSession(session.sessionId, {
      sessionState: 'STUDIO_AWAITING_MEDIA',
      studioStep: 'AWAITING_MEDIA',
      promptMessageId: prompt?.key?.id || session.promptMessageId,
      refreshTtl: true,
    });
    return;
  }

  // Studio Step 5: Preview Confirmation (1=Lanjutkan, 2=Ubah audio, 3=Ubah gambar, 4=Batalkan)
  if (session.sessionState === 'STUDIO_PREVIEW') {
    if (choice === 1) {
      await runStudioExecute({ sock, msg, chatJid, senderJid, user, session });
      return;
    }
    if (choice === 2) {
      const favs = listSoundFavorites(user.id);
      const prompt = await sendStatusMsg(sock, chatJid, formatStudioSourcePrompt(cfg, favs, ttlMin), msg);
      sessionManager.updateMediaSession(session.sessionId, {
        audioPath: null,
        sessionState: 'STUDIO_SOURCE_CHOICE',
        studioStep: 'SOURCE_CHOICE',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }
    if (choice === 3) {
      const prompt = await sendStatusMsg(
        sock,
        chatJid,
        '🖼️ Silakan kirim foto/gambar baru sekarang untuk mengganti gambar sebelumnya di Studio.',
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        mediaPath: null,
        sessionState: 'STUDIO_IMAGE_CHOICE',
        studioStep: 'IMAGE_CHOICE',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }
    if (choice === 4) {
      sessionManager.cancelSessionById(session.sessionId, 'CANCELLED');
      await sendStatusMsg(sock, chatJid, '❎ Sesi Image + Sound Studio dibatalkan.', msg);
      return;
    }
    await sendStatusMsg(
      sock,
      chatJid,
      'Balas *1* (Lanjutkan), *2* (Ubah audio), *3* (Ubah gambar), atau *4* (Batalkan).',
      msg
    );
    return;
  }

  const isVideo = session.inputMediaType === 'video' || session.inputMediaType === 'url_video';

  if (isVideo) {
    if (choice === 1) {
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'animated_sticker',
        audioSource: 'none',
        videoAudioBehavior: 'mute',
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
        videoAudioBehavior: 'original',
        replacementEnabled: false,
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }

    if (choice === 3) {
      const prompt = await sendStatusMsg(
        sock,
        chatJid,
        formatAwaitingAudioPrompt(cfg, 'replace', ttlMin),
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_replace',
        audioSource: 'replacement',
        videoAudioBehavior: 'replace',
        replacementEnabled: true,
        sessionState: 'AWAITING_AUDIO',
        promptMessageId: prompt?.key?.id || session.promptMessageId,
        refreshTtl: true,
      });
      return;
    }

    if (choice === 4) {
      if (!session.hasOriginalAudio) {
        await sendStatusMsg(
          sock,
          chatJid,
          '⚠️ Video ini tidak memiliki suara asli untuk di-loop.\nBalas *1* untuk *Animated Sticker* atau *3* untuk *Ganti Audio*.',
          msg
        );
        return;
      }
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_loop_original',
        audioSource: 'loop_original',
        videoAudioBehavior: 'loop_original',
        audioEditSettings: {
          ...session.audioEditSettings,
          loopToFit: true,
        },
        replacementEnabled: false,
        sessionState: 'QUEUED',
      });
      await executeMediaSessionJob({ sock, msg, chatJid, sessionId: session.sessionId });
      return;
    }

    if (choice === 5) {
      if (!session.hasOriginalAudio) {
        await sendStatusMsg(
          sock,
          chatJid,
          '⚠️ Video ini tidak memiliki suara asli untuk di-mix.\nBalas *3* untuk mengganti dengan audio baru, atau *1* untuk *Animated Sticker*.',
          msg
        );
        return;
      }
      const prompt = await sendStatusMsg(
        sock,
        chatJid,
        formatAwaitingAudioPrompt(cfg, 'mix', ttlMin),
        msg
      );
      sessionManager.updateMediaSession(session.sessionId, {
        selectedMode: 'sound_sticker_mix',
        audioSource: 'mix',
        videoAudioBehavior: 'mix',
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
      'Untuk video, balas angka *1* sampai *5* ya, atau ketik *batal*.',
      msg
    );
    return;
  }

  // Standard Image session choices (1=Static, 2=Direct Sound Sticker, 3=Studio, 4=Batal)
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

  if (choice === 3) {
    if (!cfg.studioEnabled) {
      await sendStatusMsg(sock, chatJid, 'ℹ️ *Image + Sound Studio* sedang dinonaktifkan admin. Balas *1* atau *2* ya.', msg);
      return;
    }
    const favs = listSoundFavorites(user.id);
    const prompt = await sendStatusMsg(sock, chatJid, formatStudioSourcePrompt(cfg, favs, ttlMin), msg);
    sessionManager.updateMediaSession(session.sessionId, {
      selectedMode: 'sound_sticker_image',
      audioSource: 'attached',
      sessionState: 'STUDIO_SOURCE_CHOICE',
      studioStep: 'SOURCE_CHOICE',
      promptMessageId: prompt?.key?.id || session.promptMessageId,
      refreshTtl: true,
    });
    return;
  }

  if (choice === 4) {
    sessionManager.cancelSessionById(session.sessionId, 'CANCELLED');
    await sendStatusMsg(sock, chatJid, '❎ Pembuatan stiker gambar dibatalkan.', msg);
    return;
  }

  await sendStatusMsg(
    sock,
    chatJid,
    'Untuk gambar, balas angka *1* (Stiker biasa), *2* (Stiker + Sound), *3* (Studio), atau *4* (Batal).',
    msg
  );
}

async function handleIncomingVideo(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  caption?: string;
  quotedId?: string | null;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, caption, quotedId } = params;
  const cfg = getBotConfig();
  const content = extractMessageContent(msg.message);
  const fileLength = Number(content?.videoMessage?.fileLength || 0);
  const maxBytes = cfg.maxVideoSizeMb * 1024 * 1024;

  // Check if user is actively waiting for audio in Studio, or explicitly quoted an AWAITING_AUDIO prompt/media to extract audio from video
  const awaitingAudio = sessionManager.findMatchingAudioSession({
    userJid: senderJid,
    chatJid,
    quotedStanzaId: quotedId,
  });
  const isExplicitQuotedMatch = Boolean(
    quotedId &&
      awaitingAudio.match &&
      (awaitingAudio.match.originalMessageId === quotedId || awaitingAudio.match.promptMessageId === quotedId)
  );
  if (awaitingAudio.match && (isStudioAudioState(awaitingAudio.match.sessionState) || isExplicitQuotedMatch)) {
    const targetSession = awaitingAudio.match;
    if (fileLength > maxBytes) {
      await sendStatusMsg(
        sock,
        chatJid,
        `❌ Ukuran video terlalu besar untuk ekstrak audio (maks ${cfg.maxVideoSizeMb} MB).`,
        msg
      );
      return;
    }
    const ack = await sendStatusMsg(sock, chatJid, '🎵 Mengekstrak audio dari video...', msg);
    try {
      const videoBuffer = await fetchIncomingMediaBuffer(msg, sock);
      if (videoBuffer.length > maxBytes) {
        throw new Error(`Ukuran video melebihi batas ${cfg.maxVideoSizeMb} MB.`);
      }
      const extracted = await extractAudioFromVideo(videoBuffer, {
        maxDurationSeconds: isStudioAudioState(targetSession.sessionState)
          ? Math.max(cfg.maxStickerDuration, 30)
          : cfg.maxStickerDuration,
      });
      const tempAudioPath = resolveConfinedTempPath(
        `sess_vid_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.ogg`
      );
      fs.writeFileSync(tempAudioPath, extracted.opusBuffer);
      await attachAudioToAwaitingSession({
        sock,
        msg,
        chatJid,
        session: targetSession,
        tempAudioPath,
        audioSource: isStudioAudioState(targetSession.sessionState) ? 'attached' : targetSession.audioSource,
        durationSeconds: extracted.durationSeconds,
      });
      return;
    } catch (err) {
      sessionManager.updateMediaSession(targetSession.sessionId, { refreshTtl: true });
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        `❌ Gagal mengekstrak suara video: ${sanitizeErrorMessage(err)}. Kirim video bersuara, file audio, atau voice note lain ya.`
      );
      return;
    }
  }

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

  // Check active Batch Mode or empty Studio Image slot first
  const batchSession = sessionManager.findBatchSession(senderJid, chatJid);
  if (batchSession) {
    if (batchSession.batchItems.length >= appConfig.maxBatchItems) {
      await sendStatusMsg(
        sock,
        chatJid,
        `📦 Batas maksimum batch (${appConfig.maxBatchItems} gambar) sudah tercapai. Ketik *selesai* untuk memproses sekarang atau *batal*.`,
        msg
      );
      return;
    }
    try {
      const buffer = await fetchIncomingMediaBuffer(msg, sock);
      if (buffer.length > maxBytes) {
        throw new Error(`Ukuran gambar melebihi batas ${cfg.maxImageSizeMb} MB.`);
      }
      const tempBatchPath = resolveConfinedTempPath(
        `batch_img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
      );
      fs.writeFileSync(tempBatchPath, buffer);
      const updated = sessionManager.addBatchItemToSession(batchSession.sessionId, {
        mediaPath: tempBatchPath,
        mimeType: content?.imageMessage?.mimetype || 'image/jpeg',
      });
      const total = updated?.batchItems.length || batchSession.batchItems.length + 1;
      await sendStatusMsg(
        sock,
        chatJid,
        `📸 Gambar ke-*${total}* masuk antrean batch (${total}/${appConfig.maxBatchItems}). Kirim gambar lagi atau ketik *selesai*!`,
        msg
      );
    } catch (err) {
      await sendStatusMsg(sock, chatJid, `❌ Gagal menambahkan gambar ke batch: ${sanitizeErrorMessage(err)}`, msg);
    }
    return;
  }

  const pendingStudioImg = sessionManager
    .listActiveMediaSessionsForUser(senderJid, chatJid)
    .find((s) => s.sessionState === 'STUDIO_IMAGE_CHOICE' && !s.mediaPath);

  if (pendingStudioImg) {
    try {
      const buffer = await fetchIncomingMediaBuffer(msg, sock);
      if (buffer.length > maxBytes) {
        throw new Error(`Ukuran gambar melebihi batas ${cfg.maxImageSizeMb} MB.`);
      }
      const tempImgPath = resolveConfinedTempPath(
        `studio_img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
      );
      fs.writeFileSync(tempImgPath, buffer);
      const ttlMin = Math.max(1, Math.round(cfg.sessionTtlSeconds / 60));
      const hasExistingAudio = Boolean(pendingStudioImg.audioPath && fs.existsSync(pendingStudioImg.audioPath));
      if (hasExistingAudio) {
        const favCount = listSoundFavorites(user.id).length;
        const updatedSession = sessionManager.updateMediaSession(pendingStudioImg.sessionId, {
          mediaPath: tempImgPath,
          mediaSize: buffer.length,
          originalMessageId: msg.key.id || pendingStudioImg.originalMessageId,
          sessionState: 'STUDIO_PREVIEW',
          studioStep: 'PREVIEW',
          refreshTtl: true,
        });
        if (updatedSession) {
          await runStudioPreview({ sock, msg, chatJid, senderJid, user, session: updatedSession });
          return;
        }
        await sendStatusMsg(
          sock,
          chatJid,
          formatStudioPreviewSummary(cfg, pendingStudioImg, favCount),
          msg
        );
        return;
      }

      const menuText = formatImageChoiceMenu({
        cfg,
        ttlMinutes: ttlMin,
        cropMode: pendingStudioImg.cropMode,
        qualityPreset: pendingStudioImg.qualityPreset,
        inStudioMode: true,
      });
      const promptMsg = await sendStatusMsg(sock, chatJid, menuText, msg);
      sessionManager.updateMediaSession(pendingStudioImg.sessionId, {
        mediaPath: tempImgPath,
        mediaSize: buffer.length,
        originalMessageId: msg.key.id || pendingStudioImg.originalMessageId,
        promptMessageId: promptMsg?.key?.id || pendingStudioImg.promptMessageId,
        sessionState: 'STUDIO_IMAGE_CHOICE',
        studioStep: 'IMAGE_CHOICE',
        refreshTtl: true,
      });
    } catch (err) {
      await sendStatusMsg(sock, chatJid, formatSeriousErrorReply(cfg, sanitizeErrorMessage(err)), msg);
    }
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
    const choiceSession = sessionManager.findMediaChoiceSession(senderJid, chatJid, quotedId);
    if (choiceSession) {
      const hint =
        choiceSession.inputMediaType === 'image' || choiceSession.inputMediaType === 'url_image'
          ? '2* atau *3 (Studio)'
          : '3* (Ganti Audio) atau *5 (Mix Audio)';
      await sendStatusMsg(
        sock,
        chatJid,
        `ℹ️ Media kamu masih menunggu pilihan mode stiker. Balas angka *${hint}* terlebih dahulu, lalu kirim audionya ya.`,
        msg
      );
      return;
    }

    // Check if user has a Studio session without image yet
    const studioNoImg = sessionManager.findStudioSession(senderJid, chatJid, quotedId);
    if (studioNoImg && !studioNoImg.mediaPath) {
      await sendStatusMsg(
        sock,
        chatJid,
        '🖼️ Kamu sedang di *Image + Sound Studio*. Kirim fotonya dulu ya sebelum mengirim audio!',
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
    sessionManager.updateMediaSession(session.sessionId, { refreshTtl: true });
    await sendStatusMsg(sock, chatJid, `❌ Audio tidak valid: ${check.error}`, msg);
    return;
  }

  const tempAudioPath = resolveConfinedTempPath(
    `sess_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.bin`
  );
  fs.writeFileSync(tempAudioPath, audioBuffer);

  await attachAudioToAwaitingSession({
    sock,
    msg,
    chatJid,
    session,
    tempAudioPath,
    audioSource: session.selectedMode === 'sound_sticker_mix' ? 'mix' : session.replacementEnabled ? 'replacement' : 'attached',
    durationSeconds: check.probe?.durationSeconds ?? null,
  });
}

async function handleIncomingUrl(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  user: UserRecord;
  url: string;
  quotedId?: string | null;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, user, url, quotedId } = params;
  const cfg = getBotConfig();

  const awaitingAudio = sessionManager.findMatchingAudioSession({
    userJid: senderJid,
    chatJid,
    quotedStanzaId: quotedId,
  });

  if (awaitingAudio.match) {
    const targetSession = awaitingAudio.match;
    const ack = await sendStatusMsg(sock, chatJid, '🔎 Mengambil dan mengekstrak audio dari link...', msg);
    const outcome = await providerRegistry.resolveUrl(url);
    if (!outcome.ok || !outcome.media) {
      sessionManager.updateMediaSession(targetSession.sessionId, { refreshTtl: true });
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        `${outcome.reason || 'Link belum didukung untuk ekstraksi audio langsung.'}\n\nKamu tetap bisa mengirim file audio, voice note, video, atau link publik lain (atau ketik *batal*).`
      );
      return;
    }

    const rawMedia = outcome.media.audioBuffer || outcome.media.videoBuffer;
    if (!rawMedia) {
      sessionManager.updateMediaSession(targetSession.sessionId, { refreshTtl: true });
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        'ℹ️ Link tersebut hanya berisi gambar tanpa suara. Kirim link video/audio lain atau file audio ya.'
      );
      return;
    }

    try {
      const extracted = await extractAudioFromVideo(rawMedia, {
        maxDurationSeconds: isStudioAudioState(targetSession.sessionState)
          ? Math.max(cfg.maxStickerDuration, 30)
          : cfg.maxStickerDuration,
      });
      const tempAudioPath = resolveConfinedTempPath(
        `sess_url_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.ogg`
      );
      fs.writeFileSync(tempAudioPath, extracted.opusBuffer);
      await attachAudioToAwaitingSession({
        sock,
        msg,
        chatJid,
        session: targetSession,
        tempAudioPath,
        audioSource: 'url_extracted',
        durationSeconds: extracted.durationSeconds,
      });
    } catch (err) {
      sessionManager.updateMediaSession(targetSession.sessionId, { refreshTtl: true });
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        `❌ Gagal mengekstrak audio dari link: ${sanitizeErrorMessage(err)}`
      );
    }
    return;
  }

  const guard = checkRateAndConcurrencyLimits(user.id);
  if (!guard.ok) {
    await sendStatusMsg(sock, chatJid, guard.message, msg);
    return;
  }

  const ack = await sendStatusMsg(sock, chatJid, '🔎 Mendeteksi dan memeriksa link media...', msg);
  const outcome = await providerRegistry.resolveUrl(url);

  if (!outcome.ok || !outcome.media) {
    const fallbackReason =
      outcome.reason ||
      'Maaf, sumber link ini belum mendukung pengambilan media secara langsung. Kamu bisa mengirimkan file media aslinya melalui WhatsApp.';
    await updateProgressMsg(sock, chatJid, ack?.key, fallbackReason);
    if (!ack?.key) {
      await sendStatusMsg(sock, chatJid, fallbackReason, msg);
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

    if (media.mediaKind === 'audio' && media.audioBuffer) {
      await updateProgressMsg(
        sock,
        chatJid,
        ack?.key,
        '🎵 Link berisi audio langsung. Ketik *studio* atau kirim gambar terlebih dahulu, lalu kirim link ini untuk dijadikan Sound Sticker!'
      );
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

      // If provider delivered separate audio stream and container had none, attach it temporarily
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
    mode === 'sound_sticker_original' ||
    mode === 'sound_sticker_replace' ||
    mode === 'sound_sticker_image' ||
    mode === 'sound_sticker_mix' ||
    mode === 'sound_sticker_loop_original';

  const trimRange =
    session.trimStart != null && session.trimEnd != null ? `${session.trimStart}-${session.trimEnd}` : null;

  const jobInputType =
    session.sourcePlatform === 'tiktok'
      ? 'tiktok'
      : mode === 'sound_sticker_replace' || mode === 'sound_sticker_mix'
        ? 'video_audio'
        : mode === 'sound_sticker_image'
          ? 'image_audio'
          : session.inputMediaType === 'image' || session.inputMediaType === 'url_image'
            ? 'image'
            : session.sourceUrl
              ? 'url'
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

      // Native Sound Sticker Path (Original, Replacement, Loop Original, Mix, or Image/Studio + Audio)
      const soundInputType =
        mode === 'sound_sticker_image'
          ? 'image_audio'
          : mode === 'sound_sticker_replace' || mode === 'sound_sticker_mix'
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
        mixAudio: mode === 'sound_sticker_mix',
        loopOriginalAudio: mode === 'sound_sticker_loop_original',
        audioEditSettings: session.audioEditSettings,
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
          : job.audioMode === 'mix'
            ? 'sound_sticker_mix'
            : job.audioMode === 'loop_original'
              ? 'sound_sticker_loop_original'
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
    hasOriginalAudio: job.audioMode === 'original' || job.audioMode === 'mix' || job.audioMode === 'loop_original',
    cropMode: job.cropMode || 'AUTO',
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
