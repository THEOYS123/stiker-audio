import fs from 'node:fs';
import {
  downloadMediaMessage,
  extractMessageContent,
  getContentType,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { logger, sanitizeErrorMessage } from '../logger';
import {
  audioToOpus,
  imageToAnimatedWebp,
  imageToWebpSticker,
  probeMediaStream,
  saveStickerPreview,
  videoToAnimatedWebp,
} from '../media/mediaProcessor';
import { resolveConfinedTempPath } from '../media/security';
import { extractFirstUrl, isTikTokUrl, mediaDownloader } from '../media/tiktokProvider';
import { removeAdmin } from '../services/adminService';
import { cancelBroadcast, confirmAndQueueBroadcast } from '../services/broadcastService';
import { buildSafeDiagnosticSummary, createBugReport } from '../services/bugReportService';
import { getBotConfig, renderTemplatePlaceholders } from '../services/configService';
import { sessionManager } from '../services/sessionService';
import {
  completeStickerJob,
  createStickerJob,
  markWelcomeSent,
  upsertUserInteraction,
} from '../services/userService';
import { handleBotCommand } from './commandHandler';
import { sendStickerOrSoundSticker } from './soundStickerAdapter';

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

async function sendStatusMsg(sock: WASocket, chatJid: string, text: string, quoted?: WAMessage): Promise<WAMessage | undefined> {
  return sock.sendMessage(chatJid, { text }, { quoted });
}

export async function handleIncomingMessages(sock: WASocket, messages: WAMessage[]): Promise<void> {
  for (const msg of messages) {
    if (!msg.message || msg.key.fromMe) continue;
    const chatJid = msg.key.remoteJid;
    if (!chatJid || chatJid === 'status@broadcast') continue;

    const senderJid = msg.key.participant || chatJid;
    const pushName = msg.pushName || null;

    try {
      const { user } = upsertUserInteraction({
        jid: senderJid,
        pushName,
        incrementUsage: true,
      });

      if (user.status === 'BLOCKED') continue;

      const cfg = getBotConfig();

      // Send one-time welcome message to first-time users
      if (!user.welcomeSent) {
        markWelcomeSent(user.id);
        const welcomeText = renderTemplatePlaceholders(cfg.welcomeMessage, {
          pushName: user.pushName,
          phone: user.phone,
          botName: cfg.botName,
          version: appConfig.appVersion,
        });
        await sock.sendMessage(chatJid, { text: welcomeText });
      }

      const rawText = extractTextFromMessage(msg);
      const content = extractMessageContent(msg.message);
      const contentType = content ? getContentType(content) : undefined;

      // 1. Check commands first (always allow admin commands & !status/!batal even in maintenance)
      if (rawText.startsWith('!')) {
        const handled = await handleBotCommand({
          sock,
          msg,
          chatJid,
          senderJid,
          user,
          rawText,
        });
        if (handled) continue;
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

      // 2. Handle active session states (confirmation, bug description, or audio reply)
      const activeSession = sessionManager.get(senderJid, chatJid);
      if (activeSession) {
        const upperText = rawText.toUpperCase();

        if (activeSession.stage === 'AWAITING_BROADCAST_CONFIRM') {
          if (upperText === 'KONFIRMASI') {
            const broadcastId = activeSession.payload?.broadcastId || '';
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
            const broadcastId = activeSession.payload?.broadcastId || '';
            sessionManager.clear(senderJid, chatJid);
            cancelBroadcast(broadcastId);
            await sendStatusMsg(sock, chatJid, `❎ Broadcast *${broadcastId}* dibatalkan.`, msg);
            continue;
          }
        }

        if (activeSession.stage === 'AWAITING_ADMIN_REMOVE_CONFIRM') {
          if (upperText === 'KONFIRMASI') {
            const targetPhone = activeSession.payload?.targetPhone || '';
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

        if (activeSession.stage === 'AWAITING_BUG_DESCRIPTION' && rawText.length > 0) {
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
            `✅ Terima kasih! Laporan bug kamu tercatat dengan ID *${created.bugId}* (${created.category}).\nKetik *!myreports* untuk memantau statusnya.`,
            msg
          );
          continue;
        }

        // Check quoted reply with audio for pending video/image session
        if (
          (activeSession.stage === 'AWAITING_AUDIO_FOR_VIDEO' ||
            activeSession.stage === 'AWAITING_AUDIO_FOR_IMAGE') &&
          contentType === 'audioMessage'
        ) {
          const quotedId = getQuotedStanzaId(msg);
          const isSingleUserPrivateChat = chatJid === senderJid;
          if ((quotedId && quotedId === activeSession.promptMessageId) || isSingleUserPrivateChat) {
            await processPairedAudioSession({
              sock,
              msg,
              chatJid,
              senderJid,
              userId: user.id,
              sessionMediaPath: activeSession.mediaPath!,
              sessionStage: activeSession.stage,
              soundStickersEnabled: cfg.soundStickersEnabled,
              language: cfg.language,
              botName: cfg.botName,
            });
            continue;
          }
        }
      }

      // 3. Detect TikTok or supported video URL
      const urlCandidate = extractFirstUrl(rawText);
      if (urlCandidate && (isTikTokUrl(urlCandidate) || mediaDownloader.isSupportedUrl(urlCandidate))) {
        await processUrlMedia({
          sock,
          msg,
          chatJid,
          senderJid,
          userId: user.id,
          url: urlCandidate,
          soundStickersEnabled: cfg.soundStickersEnabled,
          language: cfg.language,
          botName: cfg.botName,
        });
        continue;
      }

      // 4. Direct Video
      if (contentType === 'videoMessage') {
        await processDirectVideo({
          sock,
          msg,
          chatJid,
          senderJid,
          userId: user.id,
          soundStickersEnabled: cfg.soundStickersEnabled,
          language: cfg.language,
          botName: cfg.botName,
        });
        continue;
      }

      // 5. Direct Image
      if (contentType === 'imageMessage') {
        await processDirectImage({
          sock,
          msg,
          chatJid,
          senderJid,
          userId: user.id,
          soundStickersEnabled: cfg.soundStickersEnabled,
          language: cfg.language,
          botName: cfg.botName,
        });
        continue;
      }

      // 6. Standalone Audio without prior media
      if (contentType === 'audioMessage') {
        await sendStatusMsg(
          sock,
          chatJid,
          '🎵 Untuk membuat sound sticker, kirim *gambar* atau *video* terlebih dahulu, lalu balas pesan bot dengan audio/voice note ini.',
          msg
        );
        continue;
      }
    } catch (err) {
      logger.error({ err: sanitizeErrorMessage(err), chatJid }, 'Error handling incoming WhatsApp message');
    }
  }
}

async function processUrlMedia(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  userId: string;
  url: string;
  soundStickersEnabled: boolean;
  language: 'id' | 'en';
  botName: string;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, userId, url, soundStickersEnabled, language, botName } = params;
  const startedAt = Date.now();
  const isTikTok = isTikTokUrl(url);
  const job = createStickerJob({
    userId,
    inputType: isTikTok ? 'tiktok' : 'video',
    sourceType: isTikTok ? 'tiktok_url' : 'video_url',
    outputType: 'sound_sticker',
    soundEnabled: true,
  });

  const controller = new AbortController();
  sessionManager.set({
    userJid: senderJid,
    chatJid,
    stage: 'PROCESSING',
    abortController: controller,
  });

  try {
    await sendStatusMsg(sock, chatJid, '⏳ Link terdeteksi. Sedang mengunduh media...', msg);
    const resolved = await mediaDownloader.downloadFromUrl(url);
    if (controller.signal.aborted) throw new Error('Proses dibatalkan oleh pengguna.');

    await sendStatusMsg(sock, chatJid, '⚙️ Sedang mengonversi video menjadi stiker & audio Opus...', msg);
    const videoRes = await videoToAnimatedWebp(resolved.videoBuffer, {
      packName: botName,
      publisher: 'Sticker Sound Bot',
    });

    let opusRes: Awaited<ReturnType<typeof audioToOpus>> | undefined;
    if (videoRes.hasOriginalAudio || resolved.audioBuffer) {
      try {
        opusRes = await audioToOpus(resolved.audioBuffer || resolved.videoBuffer);
      } catch (audioErr) {
        logger.warn({ err: sanitizeErrorMessage(audioErr) }, 'Could not extract audio from URL video');
      }
    }

    const sendRes = await sendStickerOrSoundSticker({
      sock,
      jid: chatJid,
      webpBuffer: videoRes.webpBuffer,
      opusBuffer: opusRes?.opusBuffer,
      quoted: msg,
      soundStickersEnabled,
      language,
    });

    const previewPath = saveStickerPreview(job.jobId, videoRes.webpBuffer);
    const finalOutputType =
      sendRes.deliveredMode === 'native_experimental'
        ? 'sound_sticker'
        : sendRes.deliveredMode === 'fallback_separate'
          ? 'fallback_sticker_audio'
          : 'animated_sticker';

    completeStickerJob({
      jobId: job.jobId,
      status: 'SUCCESS',
      outputType: finalOutputType,
      soundMode:
        sendRes.deliveredMode === 'native_experimental'
          ? 'native_experimental'
          : sendRes.deliveredMode === 'fallback_separate'
            ? 'fallback_separate'
            : 'none',
      outputFileSize: videoRes.sizeBytes,
      dimensions: `${videoRes.width}x${videoRes.height}`,
      durationSeconds: videoRes.durationSeconds,
      audioInfo: opusRes ? `OGG/Opus ${Math.round(opusRes.sizeBytes / 1024)}KB` : null,
      processingTimeMs: Date.now() - startedAt,
      previewPath,
    });
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      processingTimeMs: Date.now() - startedAt,
      errorCode: 'URL_MEDIA_FAILED',
      errorMessage: errMsg,
    });
    await createBugReport({
      userId,
      reporterPhone: senderJid.split('@')[0],
      category: isTikTok ? 'TikTok URL' : 'Video URL',
      description: `Auto diagnostic error for job ${job.jobId}: ${errMsg}`,
      relatedJobId: job.jobId,
      diagnosticSummary: buildSafeDiagnosticSummary({
        errorType: 'URL_MEDIA_FAILED',
        moduleName: 'tiktokProvider',
        jobId: job.jobId,
        detail: errMsg,
      }),
      notifyAdmins: false,
    });
    await sendStatusMsg(
      sock,
      chatJid,
      `❌ Gagal memproses link video: ${errMsg}\nKetik *!bug* jika masalah ini terus terjadi.`,
      msg
    );
  } finally {
    sessionManager.clear(senderJid, chatJid);
  }
}

async function processDirectVideo(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  userId: string;
  soundStickersEnabled: boolean;
  language: 'id' | 'en';
  botName: string;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, userId, soundStickersEnabled, language, botName } = params;
  const startedAt = Date.now();
  const content = extractMessageContent(msg.message);
  const fileLength = Number(content?.videoMessage?.fileLength || 0);
  const maxBytes = appConfig.maxVideoSizeMb * 1024 * 1024;

  if (fileLength > maxBytes) {
    await sendStatusMsg(
      sock,
      chatJid,
      `❌ Ukuran video terlalu besar. Batas maksimum adalah ${appConfig.maxVideoSizeMb} MB.`,
      msg
    );
    return;
  }

  const job = createStickerJob({
    userId,
    inputType: 'video',
    sourceType: 'whatsapp_video',
    outputType: 'animated_sticker',
    soundEnabled: true,
    inputFileSize: fileLength || null,
  });

  try {
    await sendStatusMsg(sock, chatJid, '⏳ Video diterima. Sedang mengunduh dan memproses...', msg);
    const buffer = (await downloadMediaMessage(
      msg,
      'buffer',
      {},
      { logger: logger.child({ module: 'media-dl' }), reuploadRequest: sock.updateMediaMessage }
    )) as Buffer;

    if (buffer.length > maxBytes) {
      throw new Error(`Ukuran video melebihi batas ${appConfig.maxVideoSizeMb} MB.`);
    }

    const tempVideoPath = resolveConfinedTempPath(`sess_vid_${job.jobId}.bin`);
    fs.writeFileSync(tempVideoPath, buffer);
    const probe = await probeMediaStream(tempVideoPath);

    if (!probe.hasAudio) {
      // Hold video in session so user can reply with separate audio OR convert immediately
      const promptMsg = await sendStatusMsg(
        sock,
        chatJid,
        `🎬 Video ini tidak memiliki suara.\n\nBalas pesan ini dengan *audio / voice note* dalam ${Math.floor(appConfig.sessionTtlSeconds / 60)} menit untuk menjadikannya *Sound Sticker*, atau ketik *!batal* untuk membatalkan.\n\n(Sedang mengirim versi animated sticker terlebih dahulu...)`,
        msg
      );

      const videoRes = await videoToAnimatedWebp(buffer, { packName: botName });
      await sock.sendMessage(chatJid, { sticker: videoRes.webpBuffer }, { quoted: msg });
      const previewPath = saveStickerPreview(job.jobId, videoRes.webpBuffer);

      completeStickerJob({
        jobId: job.jobId,
        status: 'SUCCESS',
        outputType: 'animated_sticker',
        soundMode: 'none',
        outputFileSize: videoRes.sizeBytes,
        dimensions: '512x512',
        durationSeconds: videoRes.durationSeconds,
        processingTimeMs: Date.now() - startedAt,
        previewPath,
      });

      sessionManager.set({
        userJid: senderJid,
        chatJid,
        stage: 'AWAITING_AUDIO_FOR_VIDEO',
        promptMessageId: promptMsg?.key?.id || undefined,
        mediaPath: tempVideoPath,
        mediaSize: buffer.length,
      });
      return;
    }

    // Video has audio -> remove temp file immediately after processing
    try {
      const videoRes = await videoToAnimatedWebp(buffer, { packName: botName });
      const opusRes = await audioToOpus(buffer);

      const sendRes = await sendStickerOrSoundSticker({
        sock,
        jid: chatJid,
        webpBuffer: videoRes.webpBuffer,
        opusBuffer: opusRes.opusBuffer,
        quoted: msg,
        soundStickersEnabled,
        language,
      });

      const previewPath = saveStickerPreview(job.jobId, videoRes.webpBuffer);
      completeStickerJob({
        jobId: job.jobId,
        status: 'SUCCESS',
        outputType: sendRes.deliveredMode === 'native_experimental' ? 'sound_sticker' : 'fallback_sticker_audio',
        soundMode: sendRes.deliveredMode === 'native_experimental' ? 'native_experimental' : 'fallback_separate',
        outputFileSize: videoRes.sizeBytes,
        dimensions: '512x512',
        durationSeconds: videoRes.durationSeconds,
        audioInfo: `OGG/Opus ${Math.round(opusRes.sizeBytes / 1024)}KB`,
        processingTimeMs: Date.now() - startedAt,
        previewPath,
      });
    } finally {
      if (fs.existsSync(tempVideoPath)) fs.unlinkSync(tempVideoPath);
    }
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      processingTimeMs: Date.now() - startedAt,
      errorCode: 'VIDEO_PROCESS_FAILED',
      errorMessage: errMsg,
    });
    await sendStatusMsg(sock, chatJid, `❌ Gagal memproses video: ${errMsg}`, msg);
  }
}

async function processDirectImage(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  userId: string;
  soundStickersEnabled: boolean;
  language: 'id' | 'en';
  botName: string;
}): Promise<void> {
  const { sock, msg, chatJid, senderJid, userId, botName } = params;
  const startedAt = Date.now();
  const content = extractMessageContent(msg.message);
  const fileLength = Number(content?.imageMessage?.fileLength || 0);
  const maxBytes = appConfig.maxImageSizeMb * 1024 * 1024;

  if (fileLength > maxBytes) {
    await sendStatusMsg(sock, chatJid, `❌ Ukuran gambar melebihi batas ${appConfig.maxImageSizeMb} MB.`, msg);
    return;
  }

  const job = createStickerJob({
    userId,
    inputType: 'image',
    sourceType: 'whatsapp_image',
    outputType: 'static_sticker',
    soundEnabled: false,
    inputFileSize: fileLength || null,
  });

  try {
    await sendStatusMsg(sock, chatJid, '⏳ Gambar diterima. Sedang mengubah menjadi stiker...', msg);
    const buffer = (await downloadMediaMessage(
      msg,
      'buffer',
      {},
      { logger: logger.child({ module: 'media-dl' }), reuploadRequest: sock.updateMediaMessage }
    )) as Buffer;

    if (buffer.length > maxBytes) {
      throw new Error(`Ukuran gambar melebihi batas ${appConfig.maxImageSizeMb} MB.`);
    }

    const staticRes = await imageToWebpSticker(buffer, { packName: botName });
    await sock.sendMessage(chatJid, { sticker: staticRes.webpBuffer }, { quoted: msg });

    const previewPath = saveStickerPreview(job.jobId, staticRes.webpBuffer);
    completeStickerJob({
      jobId: job.jobId,
      status: 'SUCCESS',
      outputType: 'static_sticker',
      soundMode: 'none',
      outputFileSize: staticRes.sizeBytes,
      dimensions: '512x512',
      processingTimeMs: Date.now() - startedAt,
      previewPath,
    });

    // Save raw image temporarily in session so user can optionally reply with audio
    const tempImgPath = resolveConfinedTempPath(`sess_img_${job.jobId}.bin`);
    fs.writeFileSync(tempImgPath, buffer);
    const promptMsg = await sendStatusMsg(
      sock,
      chatJid,
      '✅ Stiker gambar selesai! Jika ingin menambahkan suara (*Sound Sticker*), balas pesan ini dengan file audio atau voice note.',
      msg
    );
    sessionManager.set({
      userJid: senderJid,
      chatJid,
      stage: 'AWAITING_AUDIO_FOR_IMAGE',
      promptMessageId: promptMsg?.key?.id || undefined,
      mediaPath: tempImgPath,
      mediaSize: buffer.length,
    });
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      processingTimeMs: Date.now() - startedAt,
      errorCode: 'IMAGE_PROCESS_FAILED',
      errorMessage: errMsg,
    });
    await sendStatusMsg(sock, chatJid, `❌ Gagal memproses gambar: ${errMsg}`, msg);
  }
}

async function processPairedAudioSession(params: {
  sock: WASocket;
  msg: WAMessage;
  chatJid: string;
  senderJid: string;
  userId: string;
  sessionMediaPath: string;
  sessionStage: 'AWAITING_AUDIO_FOR_VIDEO' | 'AWAITING_AUDIO_FOR_IMAGE';
  soundStickersEnabled: boolean;
  language: 'id' | 'en';
  botName: string;
}): Promise<void> {
  const {
    sock,
    msg,
    chatJid,
    senderJid,
    userId,
    sessionMediaPath,
    sessionStage,
    soundStickersEnabled,
    language,
    botName,
  } = params;
  const startedAt = Date.now();
  const isVideo = sessionStage === 'AWAITING_AUDIO_FOR_VIDEO';
  const job = createStickerJob({
    userId,
    inputType: isVideo ? 'video_audio' : 'image_audio',
    sourceType: 'whatsapp_reply_session',
    outputType: 'sound_sticker',
    soundEnabled: true,
  });

  try {
    if (!fs.existsSync(sessionMediaPath)) {
      throw new Error('Media sesi sebelumnya sudah kedaluwarsa. Silakan kirim ulang gambar atau video.');
    }

    await sendStatusMsg(sock, chatJid, '🎵 Audio diterima! Sedang menggabungkan media menjadi Sound Sticker...', msg);
    const baseMediaBuffer = fs.readFileSync(sessionMediaPath);
    const audioBuffer = (await downloadMediaMessage(
      msg,
      'buffer',
      {},
      { logger: logger.child({ module: 'media-dl' }), reuploadRequest: sock.updateMediaMessage }
    )) as Buffer;

    if (audioBuffer.length > appConfig.maxAudioSizeMb * 1024 * 1024) {
      throw new Error(`Ukuran audio melebihi batas ${appConfig.maxAudioSizeMb} MB.`);
    }

    const opusRes = await audioToOpus(audioBuffer);
    const stickerRes = isVideo
      ? await videoToAnimatedWebp(baseMediaBuffer, { packName: botName })
      : await imageToAnimatedWebp(baseMediaBuffer, { packName: botName, durationSeconds: Math.min(5, Math.max(1, opusRes.durationSeconds)) });

    const sendRes = await sendStickerOrSoundSticker({
      sock,
      jid: chatJid,
      webpBuffer: stickerRes.webpBuffer,
      opusBuffer: opusRes.opusBuffer,
      quoted: msg,
      soundStickersEnabled,
      language,
    });

    const previewPath = saveStickerPreview(job.jobId, stickerRes.webpBuffer);
    completeStickerJob({
      jobId: job.jobId,
      status: 'SUCCESS',
      outputType: sendRes.deliveredMode === 'native_experimental' ? 'sound_sticker' : 'fallback_sticker_audio',
      soundMode: sendRes.deliveredMode === 'native_experimental' ? 'native_experimental' : 'fallback_separate',
      outputFileSize: stickerRes.sizeBytes,
      dimensions: '512x512',
      durationSeconds: opusRes.durationSeconds,
      audioInfo: `OGG/Opus ${Math.round(opusRes.sizeBytes / 1024)}KB`,
      processingTimeMs: Date.now() - startedAt,
      previewPath,
    });
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err);
    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      processingTimeMs: Date.now() - startedAt,
      errorCode: 'SOUND_PAIR_FAILED',
      errorMessage: errMsg,
    });
    await sendStatusMsg(sock, chatJid, `❌ Gagal menggabungkan sound sticker: ${errMsg}`, msg);
  } finally {
    sessionManager.clear(senderJid, chatJid);
  }
}
