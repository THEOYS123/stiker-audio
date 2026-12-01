import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import {
  inspectSoundStickerSupport as inspectNativeSupport,
  verifyNativeSoundStickerEngine,
} from '../../services/soundSticker/soundSticker.compatibility';
import {
  buildNativeSoundStickerMessage,
  decodeSoundStickerProtobuf,
  encodeSoundStickerProtobuf,
  extractSoundStickerParts,
} from '../../services/soundSticker/soundSticker.protobuf';
import { sendNativeSoundSticker } from '../../services/soundSticker/soundSticker.sender';
import type { SoundStickerCompatibility } from '../../shared/types';

export {
  buildNativeSoundStickerMessage,
  decodeSoundStickerProtobuf,
  encodeSoundStickerProtobuf,
  extractSoundStickerParts,
  verifyNativeSoundStickerEngine,
};

export function inspectSoundStickerSupport(
  soundStickersEnabled: boolean,
  allowFallback?: boolean
): SoundStickerCompatibility {
  return inspectNativeSupport(soundStickersEnabled, allowFallback);
}

export interface SendSoundStickerResult {
  deliveredMode: 'native_field_134' | 'fallback_separate' | 'sticker_only';
  messageId?: string | null;
  fallbackReason?: string;
}

export async function sendStickerOrSoundSticker(params: {
  sock: WASocket;
  jid: string;
  webpBuffer: Buffer;
  opusBuffer?: Buffer;
  durationSeconds?: number;
  quoted?: WAMessage;
  soundStickersEnabled: boolean;
  allowFallback?: boolean;
}): Promise<SendSoundStickerResult> {
  const {
    sock,
    jid,
    webpBuffer,
    opusBuffer,
    durationSeconds = 3,
    quoted,
    soundStickersEnabled,
    allowFallback = false,
  } = params;

  if (!opusBuffer) {
    await sock.sendMessage(jid, { sticker: webpBuffer }, { quoted });
    return { deliveredMode: 'sticker_only' };
  }

  if (!soundStickersEnabled && !allowFallback) {
    throw new Error('Sound Sticker dinonaktifkan dan fallback manual dalam kondisi OFF.');
  }

  const res = await sendNativeSoundSticker({
    sock,
    jid,
    webpBuffer,
    opusBuffer,
    durationSeconds,
    quoted,
    allowFallback,
  });

  return {
    deliveredMode: res.deliveredMode,
    messageId: res.messageId,
    fallbackReason: res.fallbackReason,
  };
}
