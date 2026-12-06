import { appConfig } from '../../server/config';
import {
  audioToOpus,
  imageToAnimatedWebp,
  videoToAnimatedWebp,
} from '../../server/media/mediaProcessor';
import type { CropMode, QualityPreset } from '../../shared/types';
import {
  SoundStickerEngineError,
  validateOpusAudioBuffer,
  validateWebpStickerBuffer,
} from './soundSticker.validator';

export interface EncodeSoundStickerInput {
  inputType: 'video' | 'tiktok' | 'video_audio' | 'image_audio';
  mediaBuffer: Buffer;
  audioBuffer?: Buffer;
  replaceAudio?: boolean;
  packName: string;
  publisher?: string;
  maxDurationSeconds?: number;
  webpMaxBytes?: number;
  trimStartSeconds?: number | null;
  trimEndSeconds?: number | null;
  cropMode?: CropMode;
  qualityPreset?: QualityPreset;
  onStage?: (stage: 'ENCODING_WEBP' | 'ENCODING_AUDIO' | 'VALIDATING') => Promise<void> | void;
}

export interface EncodedSoundStickerAssets {
  webpBuffer: Buffer;
  opusBuffer: Buffer;
  width: number;
  height: number;
  durationSeconds: number;
  webpSizeBytes: number;
  audioSizeBytes: number;
  audioMimetype: string;
}

export async function encodeSoundStickerAssets(
  input: EncodeSoundStickerInput
): Promise<EncodedSoundStickerAssets> {
  const maxDuration = Math.min(
    30,
    Math.max(1, input.maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds)
  );
  const webpMaxBytes = input.webpMaxBytes ?? appConfig.soundStickerWebpMaxBytes;
  const publisher = input.publisher || 'Sticker Sound Bot';
  const cropMode = input.cropMode || 'FIT';
  const qualityPreset = input.qualityPreset || 'BALANCED';

  let webpBuffer: Buffer;
  let width = 512;
  let height = 512;
  let durationSeconds = 1;
  let opusBuffer: Buffer;
  let audioMimetype = appConfig.soundStickerAudioMimetype;

  if (input.inputType === 'image_audio') {
    const sourceAudio = input.audioBuffer;
    if (!sourceAudio || sourceAudio.length === 0) {
      throw new SoundStickerEngineError(
        'MISSING_IMAGE_AUDIO',
        'audio_check',
        'Audio baru belum tersedia untuk digabungkan dengan gambar.'
      );
    }

    await input.onStage?.('ENCODING_AUDIO');
    const opusRes = await audioToOpus(sourceAudio, {
      maxDurationSeconds: maxDuration,
      trimStartSeconds: input.trimStartSeconds,
      trimEndSeconds: input.trimEndSeconds,
      qualityPreset,
    });
    const syncedDuration = Math.min(maxDuration, Math.max(1, Math.ceil(opusRes.durationSeconds)));

    await input.onStage?.('ENCODING_WEBP');
    const imgWebpRes = await imageToAnimatedWebp(input.mediaBuffer, {
      durationSeconds: syncedDuration,
      packName: input.packName,
      publisher,
      maxBytes: webpMaxBytes,
      cropMode,
      qualityPreset,
    });

    webpBuffer = imgWebpRes.webpBuffer;
    width = imgWebpRes.width;
    height = imgWebpRes.height;
    opusBuffer = opusRes.opusBuffer;
    audioMimetype = opusRes.mimetype;
    durationSeconds = opusRes.durationSeconds;
  } else {
    // STRICT AUDIO ISOLATION:
    // videoToAnimatedWebp ALWAYS strips audio (-an).
    // When replaceAudio / video_audio is used, ONLY input.audioBuffer is allowed (never fallback to original video audio).
    const isReplacement = Boolean(input.replaceAudio || input.inputType === 'video_audio');
    if (isReplacement && (!input.audioBuffer || input.audioBuffer.length === 0)) {
      throw new SoundStickerEngineError(
        'MISSING_REPLACEMENT_AUDIO',
        'audio_check',
        'Mode ganti audio memerlukan file audio baru. Audio asli video tidak digunakan.'
      );
    }

    await input.onStage?.('ENCODING_WEBP');
    const videoRes = await videoToAnimatedWebp(input.mediaBuffer, {
      durationSeconds: maxDuration,
      trimStartSeconds: input.trimStartSeconds,
      trimEndSeconds: input.trimEndSeconds,
      cropMode,
      qualityPreset,
      packName: input.packName,
      publisher,
      maxBytes: webpMaxBytes,
    });

    const syncedAudioMax = Math.min(
      maxDuration,
      Math.max(1, Math.ceil(videoRes.durationSeconds || maxDuration))
    );

    await input.onStage?.('ENCODING_AUDIO');
    const audioSourceBuffer = isReplacement ? input.audioBuffer! : input.audioBuffer || input.mediaBuffer;
    const opusRes = await audioToOpus(audioSourceBuffer, {
      maxDurationSeconds: syncedAudioMax,
      // Apply trim only when extracting from original video/tiktok; replacement audio plays cleanly from start matched to clip duration
      trimStartSeconds: isReplacement ? null : input.trimStartSeconds,
      trimEndSeconds: isReplacement ? null : input.trimEndSeconds,
      qualityPreset,
    });

    webpBuffer = videoRes.webpBuffer;
    width = videoRes.width;
    height = videoRes.height;
    opusBuffer = opusRes.opusBuffer;
    audioMimetype = opusRes.mimetype;
    durationSeconds = Math.min(videoRes.durationSeconds, opusRes.durationSeconds) || opusRes.durationSeconds;
  }

  await input.onStage?.('VALIDATING');
  await validateWebpStickerBuffer(webpBuffer, {
    maxBytes: webpMaxBytes,
    requireAnimated: true,
  });
  await validateOpusAudioBuffer(opusBuffer, {
    maxSeconds: maxDuration,
  });

  return {
    webpBuffer,
    opusBuffer,
    width,
    height,
    durationSeconds,
    webpSizeBytes: webpBuffer.length,
    audioSizeBytes: opusBuffer.length,
    audioMimetype,
  };
}
