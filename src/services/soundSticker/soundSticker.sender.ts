import {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { appConfig } from '../../server/config';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { verifyNativeSoundStickerEngine } from './soundSticker.compatibility';
import {
  buildNativeSoundStickerMessage,
  decodeSoundStickerProtobuf,
  encodeSoundStickerProtobuf,
  extractSoundStickerParts,
} from './soundSticker.protobuf';
import {
  SoundStickerEngineError,
  validateOpusAudioBuffer,
  validateUploadedSoundStickerMedia,
  validateWebpStickerBuffer,
} from './soundSticker.validator';

export interface SendNativeSoundStickerParams {
  sock: WASocket;
  jid: string;
  webpBuffer: Buffer;
  opusBuffer: Buffer;
  durationSeconds: number;
  emoji?: string;
  quoted?: WAMessage;
  allowFallback?: boolean;
  nativeOnly?: boolean;
}

export interface SendNativeSoundStickerResult {
  deliveredMode: 'native_field_134' | 'fallback_separate';
  messageId: string | null;
  encodedByteLength: number;
  fallbackReason?: string;
}

export async function sendNativeSoundSticker(
  params: SendNativeSoundStickerParams
): Promise<SendNativeSoundStickerResult> {
  const {
    sock,
    jid,
    webpBuffer,
    opusBuffer,
    durationSeconds,
    emoji = '🎵',
    quoted,
    allowFallback = appConfig.soundStickerAllowFallback,
    nativeOnly = appConfig.soundStickerNativeOnly && !allowFallback,
  } = params;

  try {
    // 1. Ensure Baileys protobuf schema & runtime round-trip are genuinely patched
    const engineCheck = verifyNativeSoundStickerEngine();
    if (!engineCheck.ok) {
      throw new SoundStickerEngineError(
        'BAILEYS_NATIVE_INCOMPATIBLE',
        'verify_engine',
        `Skema native Sound Sticker Baileys tidak siap: ${engineCheck.errors.join('; ')}`
      );
    }

    // 2. Validate media buffers pre-upload
    await validateWebpStickerBuffer(webpBuffer, {
      maxBytes: appConfig.soundStickerWebpMaxBytes,
      requireAnimated: true,
    });
    await validateOpusAudioBuffer(opusBuffer, {
      maxSeconds: appConfig.soundStickerAudioMaxSeconds,
    });

    if (typeof sock.waUploadToServer !== 'function') {
      throw new SoundStickerEngineError(
        'UPLOAD_HELPER_UNAVAILABLE',
        'prepare_upload',
        'WASocket.waUploadToServer tidak tersedia untuk mengunggah media Sound Sticker.'
      );
    }

    // 3. Upload animated WebP sticker to WhatsApp media CDN (no local paths)
    const preparedSticker = await prepareWAMessageMedia(
      { sticker: webpBuffer },
      { upload: sock.waUploadToServer }
    );

    // 4. Upload OGG/Opus audio to WhatsApp media CDN (ptt=false, explicit seconds & mimetype)
    const audioSeconds = Math.max(1, Math.min(appConfig.soundStickerAudioMaxSeconds, Math.round(durationSeconds)));
    const preparedAudio = await prepareWAMessageMedia(
      {
        audio: opusBuffer,
        mimetype: appConfig.soundStickerAudioMimetype,
        ptt: false,
        seconds: audioSeconds,
      },
      { upload: sock.waUploadToServer }
    );

    const stickerMsg = preparedSticker.stickerMessage;
    const audioMsg = preparedAudio.audioMessage;

    if (stickerMsg && stickerMsg.isAnimated === undefined) {
      stickerMsg.isAnimated = true;
    }
    if (audioMsg && !audioMsg.seconds) {
      audioMsg.seconds = audioSeconds;
    }
    if (audioMsg) {
      audioMsg.ptt = false;
      audioMsg.mimetype = appConfig.soundStickerAudioMimetype;
    }

    // 5. Verify both uploaded media payloads carry complete encryption & CDN fields
    validateUploadedSoundStickerMedia(stickerMsg, audioMsg);

    // 6. Build native Message field 134 -> field 1 -> stickerMessage (fields 24, 25, 26)
    const nativePayload = buildNativeSoundStickerMessage({
      stickerMessage: stickerMsg!,
      audioMessage: audioMsg!,
      soundStickerFlags: 0,
      emoji,
    });

    // 7. Verify protobuf wire round-trip on the exact live message before relay
    const encodedWire = encodeSoundStickerProtobuf(nativePayload);
    const decodedCheck = decodeSoundStickerProtobuf(encodedWire);
    const parts = extractSoundStickerParts(decodedCheck);
    if (!parts.isNativeSoundSticker) {
      throw new SoundStickerEngineError(
        'PROTOBUF_ROUNDTRIP_FAILED',
        'encode_verify',
        'Payload Sound Sticker gagal verifikasi round-trip protobuf (field 134 -> field 1 -> stickerMessage.audioMessage).'
      );
    }

    // 8. Wrap into WAMessage envelope & relay as ONE single native WhatsApp message
    const fullMessage = generateWAMessageFromContent(jid, nativePayload, {
      userJid: sock.user?.id || jid,
      quoted,
    });

    if (!fullMessage.message) {
      throw new SoundStickerEngineError(
        'WA_MESSAGE_BUILD_FAILED',
        'generate_wa_message',
        'generateWAMessageFromContent mengembalikan message kosong.'
      );
    }

    await sock.relayMessage(jid, fullMessage.message, {
      messageId: fullMessage.key.id || undefined,
    });

    return {
      deliveredMode: 'native_field_134',
      messageId: fullMessage.key.id || null,
      encodedByteLength: encodedWire.length,
    };
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err);

    // Only allow fallback if admin explicitly enabled manual fallback AND nativeOnly is false
    if (allowFallback && !nativeOnly) {
      logger.warn(
        { err: safeMsg, jid },
        'Native Sound Sticker failed and manual fallback is explicitly enabled; sending separate sticker + audio'
      );
      await sock.sendMessage(jid, { sticker: webpBuffer }, { quoted });
      await sock.sendMessage(
        jid,
        {
          audio: opusBuffer,
          mimetype: appConfig.soundStickerAudioMimetype,
          ptt: false,
        },
        { quoted }
      );
      return {
        deliveredMode: 'fallback_separate',
        messageId: null,
        encodedByteLength: 0,
        fallbackReason: safeMsg,
      };
    }

    if (err instanceof SoundStickerEngineError) {
      throw err;
    }
    throw new SoundStickerEngineError('NATIVE_RELAY_FAILED', 'relay_message', safeMsg);
  }
}
