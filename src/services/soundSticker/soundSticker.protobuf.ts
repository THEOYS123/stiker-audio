import { proto } from '@whiskeysockets/baileys';

export interface BuildNativeSoundStickerInput {
  stickerMessage: proto.Message.IStickerMessage;
  audioMessage: proto.Message.IAudioMessage;
  soundStickerFlags?: number;
  emoji?: string;
}

export interface ExtractedSoundStickerParts {
  isNativeSoundSticker: boolean;
  outerField134Present: boolean;
  wrapperMessage: proto.Message.IFutureProofMessage | null;
  stickerMessage: proto.Message.IStickerMessage | null;
  audioMessage: proto.Message.IAudioMessage | null;
  soundStickerFlags: number | null;
  emoji: string | null;
}

/**
 * Builds the canonical WhatsApp Native Sound Sticker protobuf message:
 * Message {
 *   soundStickerMessage (field 134: FutureProofMessage) {
 *     message (field 1: Message) {
 *       stickerMessage (field 26: StickerMessage) {
 *         ...sticker fields,
 *         soundStickerFlags (field 24),
 *         emoji (field 25),
 *         audioMessage (field 26: AudioMessage)
 *       }
 *     }
 *   }
 * }
 */
export function buildNativeSoundStickerMessage(input: BuildNativeSoundStickerInput): proto.IMessage {
  const stickerPayload: proto.Message.IStickerMessage = {
    ...input.stickerMessage,
    isAnimated: input.stickerMessage.isAnimated ?? true,
    soundStickerFlags: input.soundStickerFlags ?? 0,
    emoji: input.emoji ?? '🎵',
    audioMessage: input.audioMessage,
  };

  return {
    soundStickerMessage: {
      message: {
        stickerMessage: stickerPayload,
      },
    },
  };
}

export function encodeSoundStickerProtobuf(message: proto.IMessage): Buffer {
  const created = proto.Message.create(message);
  return Buffer.from(proto.Message.encode(created).finish());
}

export function decodeSoundStickerProtobuf(bytes: Uint8Array): proto.Message {
  return proto.Message.decode(bytes);
}

export function extractSoundStickerParts(message: proto.IMessage | null | undefined): ExtractedSoundStickerParts {
  if (!message) {
    return {
      isNativeSoundSticker: false,
      outerField134Present: false,
      wrapperMessage: null,
      stickerMessage: null,
      audioMessage: null,
      soundStickerFlags: null,
      emoji: null,
    };
  }

  const wrapper = message.soundStickerMessage ?? null;
  const sticker = wrapper?.message?.stickerMessage ?? null;
  const audio = sticker?.audioMessage ?? null;

  return {
    isNativeSoundSticker: Boolean(wrapper && sticker && audio),
    outerField134Present: Boolean(wrapper),
    wrapperMessage: wrapper,
    stickerMessage: sticker,
    audioMessage: audio,
    soundStickerFlags: sticker?.soundStickerFlags ?? null,
    emoji: sticker?.emoji ?? null,
  };
}

export function wrapSoundStickerInDeviceSentMessage(
  soundStickerMsg: proto.IMessage,
  destinationJid: string
): proto.IMessage {
  return {
    deviceSentMessage: {
      destinationJid,
      message: soundStickerMsg,
    },
  };
}
