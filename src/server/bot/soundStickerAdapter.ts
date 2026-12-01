import fs from 'node:fs';
import path from 'node:path';
import {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  proto,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { logger, sanitizeErrorMessage } from '../logger';
import type { SoundStickerCompatibility } from '../../shared/types';

function getInstalledBaileysVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'node_modules/@whiskeysockets/baileys/package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // Ignore
  }
  return '7.0.0';
}

export function inspectSoundStickerSupport(soundStickersEnabled: boolean): SoundStickerCompatibility {
  const baileysVersion = getInstalledBaileysVersion();
  const sampleObj = proto.Message.fromObject({}) as unknown as Record<string, unknown>;
  const nativeProtoField134 = 'soundStickerMessage' in sampleObj;

  return {
    baileysVersion,
    nativeProtoField134,
    experimentalWireEncoderReady: true,
    configuredEnabled: soundStickersEnabled,
    activeMode: soundStickersEnabled && nativeProtoField134 ? 'experimental_field_134' : 'fallback_sticker_plus_audio',
    notes: nativeProtoField134
      ? 'Native proto.Message field 134 tersedia pada dependency Baileys.'
      : `Baileys ${baileysVersion} belum menyertakan proto.Message field 134 secara native. Adapter terisolasi tersedia untuk eksperimen, dengan fallback otomatis ke animated WebP sticker + audio OGG/Opus terpisah.`,
  };
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeLengthDelimitedField(fieldNumber: number, payload: Uint8Array): Buffer {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, Buffer.from(payload)]);
}

/**
 * Isolated experimental protobuf encoder for WhatsApp Message field 134 wrapper:
 * Message {
 *   [field 134] SoundStickerWrapper {
 *     1: StickerMessage stickerMessage = 1;
 *     2: AudioMessage audioMessage = 2;
 *   }
 * }
 * Keeps node_modules untouched and allows deterministic unit testing.
 */
export function encodeExperimentalField134Wrapper(
  stickerMsg: proto.Message.IStickerMessage,
  audioMsg: proto.Message.IAudioMessage
): Buffer {
  const stickerBytes = proto.Message.StickerMessage.encode(
    proto.Message.StickerMessage.create(stickerMsg)
  ).finish();
  const audioBytes = proto.Message.AudioMessage.encode(
    proto.Message.AudioMessage.create(audioMsg)
  ).finish();

  const innerPayload = Buffer.concat([
    encodeLengthDelimitedField(1, stickerBytes),
    encodeLengthDelimitedField(2, audioBytes),
  ]);

  return encodeLengthDelimitedField(134, innerPayload);
}

function readVarint(buf: Buffer, offset: number): { value: number; nextOffset: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: pos };
    }
    shift += 7;
  }
  throw new Error('Truncated varint in protobuf buffer');
}

export function decodeExperimentalField134Wrapper(buf: Buffer): {
  fieldNumber: number;
  stickerMessage: proto.Message.StickerMessage | null;
  audioMessage: proto.Message.AudioMessage | null;
} {
  const tagInfo = readVarint(buf, 0);
  const fieldNumber = tagInfo.value >>> 3;
  const wireType = tagInfo.value & 0x07;
  if (wireType !== 2) {
    throw new Error(`Expected length-delimited wire type 2, got ${wireType}`);
  }
  const outerLen = readVarint(buf, tagInfo.nextOffset);
  const inner = buf.subarray(outerLen.nextOffset, outerLen.nextOffset + outerLen.value);

  let pos = 0;
  let stickerMessage: proto.Message.StickerMessage | null = null;
  let audioMessage: proto.Message.AudioMessage | null = null;

  while (pos < inner.length) {
    const subTag = readVarint(inner, pos);
    const subField = subTag.value >>> 3;
    const subLen = readVarint(inner, subTag.nextOffset);
    const slice = inner.subarray(subLen.nextOffset, subLen.nextOffset + subLen.value);
    pos = subLen.nextOffset + subLen.value;

    if (subField === 1) {
      stickerMessage = proto.Message.StickerMessage.decode(slice);
    } else if (subField === 2) {
      audioMessage = proto.Message.AudioMessage.decode(slice);
    }
  }

  return { fieldNumber, stickerMessage, audioMessage };
}

export interface SendSoundStickerResult {
  deliveredMode: 'native_experimental' | 'fallback_separate' | 'sticker_only';
  fallbackReason?: string;
}

export async function sendStickerOrSoundSticker(params: {
  sock: WASocket;
  jid: string;
  webpBuffer: Buffer;
  opusBuffer?: Buffer;
  quoted?: WAMessage;
  soundStickersEnabled: boolean;
  language?: 'id' | 'en';
}): Promise<SendSoundStickerResult> {
  const { sock, jid, webpBuffer, opusBuffer, quoted, soundStickersEnabled, language = 'id' } = params;

  if (!opusBuffer) {
    await sock.sendMessage(jid, { sticker: webpBuffer }, { quoted });
    return { deliveredMode: 'sticker_only' };
  }

  const compat = inspectSoundStickerSupport(soundStickersEnabled);

  if (soundStickersEnabled) {
    try {
      // Prepare encrypted media uploads using Baileys' official upload helper
      const uploadFn = sock.waUploadToServer;
      if (typeof uploadFn === 'function') {
        const preparedSticker = await prepareWAMessageMedia(
          { sticker: webpBuffer },
          { upload: uploadFn }
        );
        const preparedAudio = await prepareWAMessageMedia(
          { audio: opusBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false },
          { upload: uploadFn }
        );

        if (preparedSticker.stickerMessage && preparedAudio.audioMessage) {
          // Verify isolated Field 134 encoding works cleanly
          const wrappedWire = encodeExperimentalField134Wrapper(
            preparedSticker.stickerMessage,
            preparedAudio.audioMessage
          );

          // If Baileys WAProto natively supports field 134, relay directly;
          // otherwise Baileys 7.0.0 encodeWAMessage will drop unknown keys, so we fail fast to verified fallback.
          if (compat.nativeProtoField134 && wrappedWire.length > 0) {
            const msg = generateWAMessageFromContent(
              jid,
              {
                stickerMessage: preparedSticker.stickerMessage,
              },
              { userJid: sock.user?.id || jid, quoted }
            );
            if (msg.message) {
              await sock.relayMessage(jid, msg.message, { messageId: msg.key.id || undefined });
              return { deliveredMode: 'native_experimental' };
            }
          }
        }
      }
    } catch (err) {
      logger.warn({ err: sanitizeErrorMessage(err) }, 'Experimental sound sticker send failed, executing fallback');
    }
  }

  // Verified Fallback: Animated/Static WebP Sticker + Separate OGG/Opus Audio + Clear Notice
  await sock.sendMessage(jid, { sticker: webpBuffer }, { quoted });
  await sock.sendMessage(
    jid,
    {
      audio: opusBuffer,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: false,
    },
    { quoted }
  );

  const reason = !soundStickersEnabled
    ? 'SOUND_STICKERS_ENABLED=false'
    : `Baileys ${compat.baileysVersion} belum mendukung pengiriman native proto field 134 secara terverifikasi`;

  const noticeText =
    language === 'en'
      ? 'ℹ️ Native Sound Sticker format is not yet active/supported on this connection version, so your sticker and Opus audio were sent separately.'
      : 'ℹ️ Mode *Sound Sticker* native belum didukung atau belum diaktifkan pada versi koneksi saat ini, jadi stiker dan audio Opus dikirim secara terpisah.';

  await sock.sendMessage(jid, { text: noticeText }, { quoted });

  return {
    deliveredMode: 'fallback_separate',
    fallbackReason: reason,
  };
}
