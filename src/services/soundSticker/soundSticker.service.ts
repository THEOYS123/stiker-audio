import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../../server/config';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { saveStickerPreview } from '../../server/media/mediaProcessor';
import { buildSafeDiagnosticSummary, createBugReport } from '../../server/services/bugReportService';
import { completeStickerJob } from '../../server/services/userService';
import type { StickerJobRecord } from '../../shared/types';
import { inspectSoundStickerSupport } from './soundSticker.compatibility';
import { encodeSoundStickerAssets } from './soundSticker.encoder';
import { sendNativeSoundSticker } from './soundSticker.sender';
import { SoundStickerEngineError } from './soundSticker.validator';

export const USER_NATIVE_FAILURE_MESSAGE =
  '❌ Maaf, proses Sound Sticker belum berhasil karena ada masalah pada sistem pengiriman native. Media kamu tidak dikirim sebagai stiker biasa. Silakan coba kembali nanti.';

export interface ProcessAndSendSoundStickerParams {
  sock: WASocket;
  chatJid: string;
  senderJid: string;
  userId: string;
  job: StickerJobRecord;
  startedAt: number;
  inputType: 'video' | 'tiktok' | 'video_audio' | 'image_audio';
  mediaBuffer: Buffer;
  audioBuffer?: Buffer;
  quoted?: WAMessage;
  botName: string;
  soundStickersEnabled: boolean;
  allowFallback: boolean;
  emoji?: string;
}

export async function processAndSendSoundSticker(
  params: ProcessAndSendSoundStickerParams
): Promise<boolean> {
  const {
    sock,
    chatJid,
    senderJid,
    userId,
    job,
    startedAt,
    inputType,
    mediaBuffer,
    audioBuffer,
    quoted,
    botName,
    soundStickersEnabled,
    allowFallback,
    emoji = '🎵',
  } = params;

  const effectiveAllowFallback = Boolean(allowFallback);
  const effectiveNativeOnly = appConfig.soundStickerNativeOnly && !effectiveAllowFallback;

  try {
    if (!soundStickersEnabled && !effectiveAllowFallback) {
      throw new SoundStickerEngineError(
        'SOUND_STICKER_DISABLED',
        'config_check',
        'Fitur Sound Sticker sedang dinonaktifkan pada pengaturan admin.'
      );
    }

    const compat = inspectSoundStickerSupport(soundStickersEnabled, effectiveAllowFallback);
    if (!compat.configValid) {
      throw new SoundStickerEngineError(
        'INVALID_SOUND_STICKER_CONFIG',
        'config_check',
        compat.configErrors.join('; ')
      );
    }

    if (soundStickersEnabled && !compat.roundTripVerified && !effectiveAllowFallback) {
      throw new SoundStickerEngineError(
        'NATIVE_SCHEMA_NOT_READY',
        'compat_check',
        compat.notes
      );
    }

    const encoded = await encodeSoundStickerAssets({
      inputType,
      mediaBuffer,
      audioBuffer,
      packName: botName,
      publisher: 'Sticker Sound Bot',
      maxDurationSeconds: appConfig.soundStickerAudioMaxSeconds,
      webpMaxBytes: appConfig.soundStickerWebpMaxBytes,
    });

    const sendRes = await sendNativeSoundSticker({
      sock,
      jid: chatJid,
      webpBuffer: encoded.webpBuffer,
      opusBuffer: encoded.opusBuffer,
      durationSeconds: encoded.durationSeconds,
      emoji,
      quoted,
      allowFallback: effectiveAllowFallback,
      nativeOnly: effectiveNativeOnly,
    });

    const previewPath = saveStickerPreview(job.jobId, encoded.webpBuffer);
    const isNative = sendRes.deliveredMode === 'native_field_134';

    completeStickerJob({
      jobId: job.jobId,
      status: 'SUCCESS',
      outputType: isNative ? 'sound_sticker' : 'fallback_sticker_audio',
      soundMode: isNative ? 'native_field_134' : 'fallback_separate',
      outputFileSize: encoded.webpSizeBytes,
      dimensions: `${encoded.width}x${encoded.height}`,
      durationSeconds: encoded.durationSeconds,
      audioInfo: `OGG/Opus ${Math.max(1, Math.round(encoded.audioSizeBytes / 1024))}KB (${encoded.durationSeconds.toFixed(1)}s)`,
      processingTimeMs: Date.now() - startedAt,
      previewPath,
    });

    return true;
  } catch (err) {
    const safeErr = sanitizeErrorMessage(err);
    const errorCode = err instanceof SoundStickerEngineError ? err.code : 'SOUND_STICKER_NATIVE_FAILED';
    const stage = err instanceof SoundStickerEngineError ? err.stage : 'process_send';

    logger.error(
      { jobId: job.jobId, inputType, errorCode, stage, err: safeErr },
      'Native Sound Sticker processing/delivery failed (strict no-fallback enforced)'
    );

    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      outputType: 'sound_sticker',
      soundMode: 'none',
      processingTimeMs: Date.now() - startedAt,
      errorCode,
      errorMessage: safeErr,
    });

    await createBugReport({
      userId,
      reporterPhone: senderJid.split('@')[0] || senderJid,
      category: 'Sound Sticker Native',
      description: `Kegagalan pengiriman Sound Sticker native pada job ${job.jobId} (${inputType}, stage=${stage}): ${safeErr}`,
      relatedJobId: job.jobId,
      diagnosticSummary: buildSafeDiagnosticSummary({
        errorType: errorCode,
        moduleName: 'soundSticker.service',
        jobId: job.jobId,
        detail: `${stage}: ${safeErr}`,
      }),
      notifyAdmins: true,
    });

    await sock.sendMessage(chatJid, { text: USER_NATIVE_FAILURE_MESSAGE }, { quoted });
    return false;
  }
}

export { inspectSoundStickerSupport as getSoundStickerCompatibility } from './soundSticker.compatibility';
