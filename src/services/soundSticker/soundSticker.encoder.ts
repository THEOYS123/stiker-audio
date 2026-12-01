import { appConfig } from '../../server/config';
import {
  audioToOpus,
  imageToAnimatedWebp,
  videoToAnimatedWebp,
} from '../../server/media/mediaProcessor';
import {
  validateOpusAudioBuffer,
  validateWebpStickerBuffer,
} from './soundSticker.validator';

export interface EncodeSoundStickerInput {
  inputType: 'video' | 'tiktok' | 'video_audio' | 'image_audio';
  mediaBuffer: Buffer;
  audioBuffer?: Buffer;
  packName: string;
  publisher?: string;
  maxDurationSeconds?: number;
  webpMaxBytes?: number;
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

  let webpBuffer: Buffer;
  let width = 512;
  let height = 512;
  let durationSeconds = 1;
  let opusBuffer: Buffer;
  let audioMimetype = appConfig.soundStickerAudioMimetype;

  if (input.inputType === 'image_audio') {
    const sourceAudio = input.audioBuffer || input.mediaBuffer;
    const opusRes = await audioToOpus(sourceAudio, {
      maxDurationSeconds: maxDuration,
    });
    const syncedDuration = Math.min(maxDuration, Math.max(1, Math.ceil(opusRes.durationSeconds)));
    const imgWebpRes = await imageToAnimatedWebp(input.mediaBuffer, {
      durationSeconds: syncedDuration,
      packName: input.packName,
      publisher,
      maxBytes: webpMaxBytes,
    });

    webpBuffer = imgWebpRes.webpBuffer;
    width = imgWebpRes.width;
    height = imgWebpRes.height;
    opusBuffer = opusRes.opusBuffer;
    audioMimetype = opusRes.mimetype;
    durationSeconds = opusRes.durationSeconds;
  } else {
    const videoRes = await videoToAnimatedWebp(input.mediaBuffer, {
      durationSeconds: maxDuration,
      packName: input.packName,
      publisher,
      maxBytes: webpMaxBytes,
    });

    const syncedAudioMax = Math.min(
      maxDuration,
      Math.max(1, Math.ceil(videoRes.durationSeconds || maxDuration))
    );
    const opusRes = await audioToOpus(input.audioBuffer || input.mediaBuffer, {
      maxDurationSeconds: syncedAudioMax,
    });

    webpBuffer = videoRes.webpBuffer;
    width = videoRes.width;
    height = videoRes.height;
    opusBuffer = opusRes.opusBuffer;
    audioMimetype = opusRes.mimetype;
    durationSeconds = Math.min(videoRes.durationSeconds, opusRes.durationSeconds) || opusRes.durationSeconds;
  }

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
