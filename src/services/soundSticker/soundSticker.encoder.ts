import { appConfig } from '../../server/config';
import {
  audioToOpus,
  imageToAnimatedWebp,
  mixAudioTracksToOpus,
  videoToAnimatedWebp,
} from '../../server/media/mediaProcessor';
import type { AudioEditSettings, CropMode, QualityPreset } from '../../shared/types';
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
  mixAudio?: boolean;
  loopOriginalAudio?: boolean;
  audioEditSettings?: Partial<AudioEditSettings>;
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
  const cropMode = input.cropMode || 'AUTO';
  const qualityPreset = input.qualityPreset || 'BALANCED';
  const audioEdit: Partial<AudioEditSettings> = {
    ...(input.audioEditSettings || {}),
  };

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
      trimStartSeconds: audioEdit.trimStart ?? input.trimStartSeconds,
      trimEndSeconds: audioEdit.trimEnd ?? input.trimEndSeconds,
      qualityPreset,
      audioEdit,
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
    // When replaceAudio / video_audio is used without mixAudio, ONLY input.audioBuffer is allowed.
    const isMix = Boolean(input.mixAudio);
    const isReplacement = !isMix && Boolean(input.replaceAudio || input.inputType === 'video_audio');
    if (isReplacement && (!input.audioBuffer || input.audioBuffer.length === 0)) {
      throw new SoundStickerEngineError(
        'MISSING_REPLACEMENT_AUDIO',
        'audio_check',
        'Mode ganti audio memerlukan file audio baru. Audio asli video tidak digunakan.'
      );
    }
    if (isMix && (!input.audioBuffer || input.audioBuffer.length === 0)) {
      throw new SoundStickerEngineError(
        'MISSING_MIX_AUDIO',
        'audio_check',
        'Mode mix audio memerlukan audio tambahan untuk digabung dengan audio asli video.'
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
    let opusRes;
    if (isMix) {
      if (!videoRes.hasOriginalAudio) {
        throw new SoundStickerEngineError(
          'MISSING_ORIGINAL_AUDIO_FOR_MIX',
          'audio_check',
          'Video tidak memiliki suara asli untuk di-mix. Gunakan mode Ganti Audio.'
        );
      }
      opusRes = await mixAudioTracksToOpus(input.mediaBuffer, input.audioBuffer!, {
        maxDurationSeconds: syncedAudioMax,
        qualityPreset,
        audioEdit,
      });
    } else {
      const audioSourceBuffer = isReplacement ? input.audioBuffer! : input.audioBuffer || input.mediaBuffer;
      const effectiveAudioEdit: Partial<AudioEditSettings> = {
        ...audioEdit,
        loopToFit: Boolean(audioEdit.loopToFit || (!isReplacement && input.loopOriginalAudio)),
      };
      opusRes = await audioToOpus(audioSourceBuffer, {
        maxDurationSeconds: syncedAudioMax,
        trimStartSeconds: isReplacement ? audioEdit.trimStart ?? null : input.trimStartSeconds,
        trimEndSeconds: isReplacement ? audioEdit.trimEnd ?? null : input.trimEndSeconds,
        qualityPreset,
        audioEdit: effectiveAudioEdit,
      });
    }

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

