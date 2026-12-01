import crypto from 'node:crypto';
import fs from 'node:fs';
import sharp from 'sharp';
import { proto } from '@whiskeysockets/baileys';
import { appConfig } from '../../server/config';
import { probeMediaStream } from '../../server/media/mediaProcessor';
import { resolveConfinedTempPath } from '../../server/media/security';

export class SoundStickerEngineError extends Error {
  public readonly code: string;
  public readonly stage: string;

  constructor(code: string, stage: string, message: string) {
    super(message);
    this.name = 'SoundStickerEngineError';
    this.code = code;
    this.stage = stage;
  }
}

export async function validateWebpStickerBuffer(
  webpBuffer: Buffer,
  options: { maxBytes?: number; requireAnimated?: boolean } = {}
): Promise<{ width: number; height: number; isAnimated: boolean; hasExif: boolean; sizeBytes: number }> {
  const maxBytes = options.maxBytes ?? appConfig.soundStickerWebpMaxBytes;
  if (!Buffer.isBuffer(webpBuffer) || webpBuffer.length < 16) {
    throw new SoundStickerEngineError('INVALID_WEBP', 'validate_webp', 'Buffer WebP kosong atau rusak.');
  }
  if (
    webpBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    webpBuffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new SoundStickerEngineError('INVALID_WEBP_HEADER', 'validate_webp', 'Header RIFF/WEBP tidak valid.');
  }
  if (webpBuffer.length > maxBytes) {
    throw new SoundStickerEngineError(
      'WEBP_TOO_LARGE',
      'validate_webp',
      `Ukuran WebP (${webpBuffer.length} bytes) melebihi batas ${maxBytes} bytes.`
    );
  }

  const meta = await sharp(webpBuffer).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0 || width > 512 || height > 512) {
    throw new SoundStickerEngineError(
      'INVALID_WEBP_DIMENSIONS',
      'validate_webp',
      `Dimensi WebP tidak valid (${width}x${height}); maksimum 512x512.`
    );
  }

  const isAnimated = webpBuffer.includes(Buffer.from('ANIM')) || (meta.pages ?? 1) > 1;
  if (options.requireAnimated && !isAnimated) {
    throw new SoundStickerEngineError(
      'WEBP_NOT_ANIMATED',
      'validate_webp',
      'Animated WebP tidak memiliki chunk animasi (ANIM/frames).'
    );
  }

  const hasExif = webpBuffer.includes(Buffer.from('EXIF'));
  return {
    width,
    height,
    isAnimated,
    hasExif,
    sizeBytes: webpBuffer.length,
  };
}

export async function validateOpusAudioBuffer(
  opusBuffer: Buffer,
  options: { maxSeconds?: number; maxBytes?: number } = {}
): Promise<{ durationSeconds: number; codec: string; sizeBytes: number }> {
  const maxSeconds = options.maxSeconds ?? appConfig.soundStickerAudioMaxSeconds;
  const maxBytes = options.maxBytes ?? 512 * 1024;

  if (!Buffer.isBuffer(opusBuffer) || opusBuffer.length < 28) {
    throw new SoundStickerEngineError('INVALID_AUDIO_BUFFER', 'validate_audio', 'Buffer audio OGG/Opus kosong atau rusak.');
  }
  if (opusBuffer.toString('ascii', 0, 4) !== 'OggS') {
    throw new SoundStickerEngineError('INVALID_OGG_HEADER', 'validate_audio', 'Audio bukan container OggS yang valid.');
  }
  if (opusBuffer.length > maxBytes) {
    throw new SoundStickerEngineError(
      'AUDIO_TOO_LARGE',
      'validate_audio',
      `Ukuran audio Opus (${opusBuffer.length} bytes) melebihi batas ${maxBytes} bytes.`
    );
  }

  const probePath = resolveConfinedTempPath(`val_opus_${crypto.randomBytes(6).toString('hex')}.ogg`);
  try {
    fs.writeFileSync(probePath, opusBuffer);
    const probe = await probeMediaStream(probePath);
    if (probe.hasVideo || !probe.hasAudio || probe.audioCodec !== 'opus') {
      throw new SoundStickerEngineError(
        'INVALID_OPUS_STREAM',
        'validate_audio',
        `Stream audio tidak valid (codec=${probe.audioCodec}, hasAudio=${probe.hasAudio}, hasVideo=${probe.hasVideo}).`
      );
    }
    if (probe.durationSeconds <= 0 || probe.durationSeconds > maxSeconds + 1.5) {
      throw new SoundStickerEngineError(
        'INVALID_AUDIO_DURATION',
        'validate_audio',
        `Durasi audio (${probe.durationSeconds}s) tidak valid atau melebihi batas ${maxSeconds}s.`
      );
    }

    return {
      durationSeconds: probe.durationSeconds,
      codec: probe.audioCodec,
      sizeBytes: opusBuffer.length,
    };
  } finally {
    try {
      if (fs.existsSync(probePath)) fs.unlinkSync(probePath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function hasNonEmptyBytes(val: Uint8Array | null | undefined): boolean {
  return Boolean(val && val.length > 0);
}

export function validateUploadedSoundStickerMedia(
  stickerMsg: proto.Message.IStickerMessage | null | undefined,
  audioMsg: proto.Message.IAudioMessage | null | undefined
): void {
  if (!stickerMsg) {
    throw new SoundStickerEngineError('MISSING_STICKER_UPLOAD', 'validate_upload', 'Upload StickerMessage tidak tersedia.');
  }
  if (!audioMsg) {
    throw new SoundStickerEngineError('MISSING_AUDIO_UPLOAD', 'validate_upload', 'Upload AudioMessage tidak tersedia.');
  }

  if (
    !stickerMsg.url ||
    !stickerMsg.directPath ||
    !hasNonEmptyBytes(stickerMsg.mediaKey) ||
    !hasNonEmptyBytes(stickerMsg.fileSha256) ||
    !hasNonEmptyBytes(stickerMsg.fileEncSha256) ||
    Number(stickerMsg.fileLength || 0) <= 0
  ) {
    throw new SoundStickerEngineError(
      'INVALID_STICKER_UPLOAD_META',
      'validate_upload',
      'Metadata enkripsi/URL upload StickerMessage tidak lengkap.'
    );
  }

  if (stickerMsg.mimetype !== 'image/webp') {
    throw new SoundStickerEngineError(
      'INVALID_STICKER_MIMETYPE',
      'validate_upload',
      `Mimetype StickerMessage harus image/webp, diterima: ${stickerMsg.mimetype || 'kosong'}`
    );
  }

  if (
    !audioMsg.url ||
    !audioMsg.directPath ||
    !hasNonEmptyBytes(audioMsg.mediaKey) ||
    !hasNonEmptyBytes(audioMsg.fileSha256) ||
    !hasNonEmptyBytes(audioMsg.fileEncSha256) ||
    Number(audioMsg.fileLength || 0) <= 0
  ) {
    throw new SoundStickerEngineError(
      'INVALID_AUDIO_UPLOAD_META',
      'validate_upload',
      'Metadata enkripsi/URL upload AudioMessage tidak lengkap.'
    );
  }

  if (audioMsg.mimetype !== appConfig.soundStickerAudioMimetype) {
    throw new SoundStickerEngineError(
      'INVALID_AUDIO_MIMETYPE',
      'validate_upload',
      `Mimetype AudioMessage harus ${appConfig.soundStickerAudioMimetype}, diterima: ${audioMsg.mimetype || 'kosong'}`
    );
  }

  if (audioMsg.ptt !== false) {
    throw new SoundStickerEngineError('INVALID_AUDIO_PTT', 'validate_upload', 'AudioMessage pada Sound Sticker harus memiliki ptt=false.');
  }

  if (Number(audioMsg.seconds || 0) < 1) {
    throw new SoundStickerEngineError('INVALID_AUDIO_SECONDS', 'validate_upload', 'Durasi AudioMessage upload harus >= 1 detik.');
  }
}
