import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../../server/config';
import { getDb } from '../../server/db/database';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { probeMediaCapabilities, saveStickerPreview } from '../../server/media/mediaProcessor';
import { buildSafeDiagnosticSummary, createBugReport } from '../../server/services/bugReportService';
import { completeStickerJob, updateJobStageStatus } from '../../server/services/userService';
import type {
  AudioEditSettings,
  AudioSourceMode,
  CropMode,
  NativeSoundStickerTelemetry,
  QualityPreset,
  StickerJobRecord,
} from '../../shared/types';
import { inspectSoundStickerSupport, verifyNativeSoundStickerEngine } from './soundSticker.compatibility';
import { encodeSoundStickerAssets } from './soundSticker.encoder';
import { sendNativeSoundSticker } from './soundSticker.sender';
import { SoundStickerEngineError } from './soundSticker.validator';

export const USER_NATIVE_FAILURE_MESSAGE =
  '❌ Maaf, proses Sound Sticker belum berhasil karena ada kendala pada sistem pengiriman native. Media kamu tidak dikirim sebagai stiker biasa. Kamu bisa ketik *ulangi* atau coba kembali beberapa saat lagi.';

export function getNativeSoundStickerTelemetry(): NativeSoundStickerTelemetry {
  const db = getDb();
  const row = db.prepare('SELECT * FROM native_engine_telemetry WHERE id = 1').get() as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    return {
      lastSuccessAt: null,
      lastSuccessJobId: null,
      lastFailureAt: null,
      lastFailureReason: null,
      lastFailureJobId: null,
      lastTestAt: null,
      lastTestOk: null,
      lastTestDetails: null,
    };
  }
  return {
    lastSuccessAt: row.last_success_at ? String(row.last_success_at) : null,
    lastSuccessJobId: row.last_success_job_id ? String(row.last_success_job_id) : null,
    lastFailureAt: row.last_failure_at ? String(row.last_failure_at) : null,
    lastFailureReason: row.last_failure_reason ? String(row.last_failure_reason) : null,
    lastFailureJobId: row.last_failure_job_id ? String(row.last_failure_job_id) : null,
    lastTestAt: row.last_test_at ? String(row.last_test_at) : null,
    lastTestOk: row.last_test_ok !== null && row.last_test_ok !== undefined ? Boolean(row.last_test_ok) : null,
    lastTestDetails: row.last_test_details ? String(row.last_test_details) : null,
  };
}

export function recordNativeSendSuccess(jobId: string): void {
  const db = getDb();
  db.prepare(
    'UPDATE native_engine_telemetry SET last_success_at = ?, last_success_job_id = ? WHERE id = 1'
  ).run(new Date().toISOString(), jobId);
}

export function recordNativeSendFailure(jobId: string, reason: string): void {
  const db = getDb();
  db.prepare(
    'UPDATE native_engine_telemetry SET last_failure_at = ?, last_failure_reason = ?, last_failure_job_id = ? WHERE id = 1'
  ).run(new Date().toISOString(), reason.slice(0, 300), jobId);
}

export async function runNativeEngineSelfTest(): Promise<NativeSoundStickerTelemetry> {
  const protoCheck = verifyNativeSoundStickerEngine();
  const mediaCaps = await probeMediaCapabilities();
  const ok = protoCheck.ok && mediaCaps.ffmpegAvailable && mediaCaps.libopus && mediaCaps.libwebpAnim && mediaCaps.sharpAvailable;
  const details = ok
    ? `Protobuf F134/F26/RT OK · FFmpeg ${mediaCaps.ffmpegVersion || 'ready'} · libopus + libwebp_anim + Sharp OK`
    : [
        ...protoCheck.errors,
        !mediaCaps.ffmpegAvailable ? 'FFmpeg missing' : '',
        !mediaCaps.libopus ? 'libopus missing' : '',
        !mediaCaps.libwebpAnim ? 'libwebp_anim missing' : '',
      ]
        .filter(Boolean)
        .join('; ');

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE native_engine_telemetry SET last_test_at = ?, last_test_ok = ?, last_test_details = ? WHERE id = 1'
  ).run(now, ok ? 1 : 0, details.slice(0, 400));

  return getNativeSoundStickerTelemetry();
}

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
  replaceAudio?: boolean;
  mixAudio?: boolean;
  loopOriginalAudio?: boolean;
  audioEditSettings?: Partial<AudioEditSettings>;
  audioMode?: AudioSourceMode;
  quoted?: WAMessage;
  botName: string;
  soundStickersEnabled: boolean;
  allowFallback: boolean;
  nativeOnly?: boolean;
  maxDurationSeconds?: number;
  trimStartSeconds?: number | null;
  trimEndSeconds?: number | null;
  cropMode?: CropMode;
  qualityPreset?: QualityPreset;
  emoji?: string;
  onStage?: (stage: 'ENCODING_WEBP' | 'ENCODING_AUDIO' | 'VALIDATING' | 'UPLOADING' | 'SENDING') => Promise<void> | void;
  suppressFailureChatNotice?: boolean;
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
    replaceAudio,
    mixAudio,
    loopOriginalAudio,
    audioEditSettings,
    audioMode,
    quoted,
    botName,
    soundStickersEnabled,
    allowFallback,
    nativeOnly,
    maxDurationSeconds,
    trimStartSeconds,
    trimEndSeconds,
    cropMode,
    qualityPreset,
    emoji = '🎵',
    onStage,
    suppressFailureChatNotice = false,
  } = params;

  const effectiveAllowFallback = Boolean(allowFallback);
  const effectiveNativeOnly = (nativeOnly ?? appConfig.soundStickerNativeOnly) && !effectiveAllowFallback;
  const effectiveAudioMode: AudioSourceMode =
    audioMode ||
    (mixAudio
      ? 'mix'
      : loopOriginalAudio
        ? 'loop_original'
        : replaceAudio || inputType === 'video_audio'
          ? 'replacement'
          : inputType === 'image_audio'
            ? 'attached'
            : 'original');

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
      replaceAudio,
      mixAudio,
      loopOriginalAudio,
      audioEditSettings,
      packName: botName,
      publisher: 'Sticker Sound Bot',
      maxDurationSeconds: maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds,
      webpMaxBytes: appConfig.soundStickerWebpMaxBytes,
      trimStartSeconds,
      trimEndSeconds,
      cropMode,
      qualityPreset,
      onStage: async (s) => {
        await onStage?.(s);
      },
    });

    updateJobStageStatus(job.jobId, 'UPLOADING');
    await onStage?.('UPLOADING');

    updateJobStageStatus(job.jobId, 'SENDING');
    await onStage?.('SENDING');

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
    if (isNative) {
      recordNativeSendSuccess(job.jobId);
    }

    completeStickerJob({
      jobId: job.jobId,
      status: 'SUCCESS',
      outputType: isNative ? 'sound_sticker' : 'fallback_sticker_audio',
      audioMode: effectiveAudioMode,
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

    recordNativeSendFailure(job.jobId, safeErr);

    completeStickerJob({
      jobId: job.jobId,
      status: 'FAILED',
      outputType: 'sound_sticker',
      audioMode: effectiveAudioMode,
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

    if (!suppressFailureChatNotice) {
      await sock.sendMessage(chatJid, { text: USER_NATIVE_FAILURE_MESSAGE }, { quoted });
    }
    return false;
  }
}

export const NativeSoundStickerEngine = {
  processAndSend: processAndSendSoundSticker,
  testEngine: runNativeEngineSelfTest,
  getTelemetry: getNativeSoundStickerTelemetry,
  inspectSupport: inspectSoundStickerSupport,
};

export { inspectSoundStickerSupport as getSoundStickerCompatibility } from './soundSticker.compatibility';

