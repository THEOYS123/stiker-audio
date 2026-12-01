import fs from 'node:fs';
import path from 'node:path';
import {
  getContentType,
  normalizeMessageContent,
  proto,
} from '@whiskeysockets/baileys';
import { appConfig, validateSoundStickerConfig } from '../../server/config';
import type { SoundStickerCompatibility } from '../../shared/types';

export function getInstalledBaileysVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'node_modules/@whiskeysockets/baileys/package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // Ignore read error
  }
  return '7.0.0';
}

export interface NativeVerificationResult {
  ok: boolean;
  baileysVersion: string;
  nativeProtoField134: boolean;
  stickerAudioField26: boolean;
  stickerFlagsField24: boolean;
  stickerEmojiField25: boolean;
  normalizeUnwrapsField134: boolean;
  relayMediaTypePatched: boolean;
  reportingField134Patched: boolean;
  roundTripVerified: boolean;
  encodedByteLength: number;
  errors: string[];
}

export function verifyNativeSoundStickerEngine(): NativeVerificationResult {
  const baileysVersion = getInstalledBaileysVersion();
  const errors: string[] = [];

  const msgTemplate = proto.Message.fromObject({}) as unknown as Record<string, unknown>;
  const stickerTemplate = proto.Message.StickerMessage.fromObject({}) as unknown as Record<string, unknown>;

  const nativeProtoField134 = 'soundStickerMessage' in msgTemplate;
  const stickerAudioField26 = 'audioMessage' in stickerTemplate;
  const stickerFlagsField24 = 'soundStickerFlags' in stickerTemplate;
  const stickerEmojiField25 = 'emoji' in stickerTemplate;

  if (!nativeProtoField134) {
    errors.push('proto.Message field 134 (soundStickerMessage) tidak ditemukan pada Baileys WAProto.');
  }
  if (!stickerAudioField26) {
    errors.push('proto.Message.StickerMessage field 26 (audioMessage) tidak ditemukan pada Baileys WAProto.');
  }

  let normalizeUnwrapsField134 = false;
  let roundTripVerified = false;
  let encodedByteLength = 0;

  try {
    const sampleMessage = proto.Message.create({
      soundStickerMessage: {
        message: {
          stickerMessage: {
            url: 'https://mmg.whatsapp.net/o1/v/t62.7118-24/sample.enc',
            directPath: '/o1/v/t62.7118-24/sample.enc',
            mediaKey: Buffer.alloc(32, 7),
            fileSha256: Buffer.alloc(32, 8),
            fileEncSha256: Buffer.alloc(32, 9),
            fileLength: 12345,
            mimetype: 'image/webp',
            width: 512,
            height: 512,
            isAnimated: true,
            soundStickerFlags: 0,
            emoji: '🎵',
            audioMessage: {
              url: 'https://mmg.whatsapp.net/o1/v/t62.15578-24/audio.enc',
              directPath: '/o1/v/t62.15578-24/audio.enc',
              mediaKey: Buffer.alloc(32, 3),
              fileSha256: Buffer.alloc(32, 4),
              fileEncSha256: Buffer.alloc(32, 5),
              fileLength: 6789,
              mimetype: appConfig.soundStickerAudioMimetype,
              seconds: 3,
              ptt: false,
            },
          },
        },
      },
    });

    const wire = proto.Message.encode(sampleMessage).finish();
    encodedByteLength = wire.length;
    const decoded = proto.Message.decode(wire);

    const rawType = getContentType(decoded);
    const normalized = normalizeMessageContent(decoded);
    const normalizedType = normalized ? getContentType(normalized) : undefined;
    normalizeUnwrapsField134 = rawType === 'soundStickerMessage' && normalizedType === 'stickerMessage';

    const decodedAudio = decoded.soundStickerMessage?.message?.stickerMessage?.audioMessage;
    const deviceWrapped = proto.Message.encode(
      proto.Message.create({
        deviceSentMessage: {
          destinationJid: '628000000000@s.whatsapp.net',
          message: decoded,
        },
      })
    ).finish();
    const deviceDecoded = proto.Message.decode(deviceWrapped);
    const preservedDeviceAudio =
      deviceDecoded.deviceSentMessage?.message?.soundStickerMessage?.message?.stickerMessage?.audioMessage;

    roundTripVerified = Boolean(
      nativeProtoField134 &&
        stickerAudioField26 &&
        normalizeUnwrapsField134 &&
        decodedAudio?.mimetype === appConfig.soundStickerAudioMimetype &&
        decodedAudio?.ptt === false &&
        Number(decodedAudio?.seconds) === 3 &&
        preservedDeviceAudio?.mimetype === appConfig.soundStickerAudioMimetype
    );

    if (!normalizeUnwrapsField134) {
      errors.push('normalizeMessageContent belum meng-unwrap soundStickerMessage ke stickerMessage.');
    }
    if (!roundTripVerified) {
      errors.push('Verifikasi round-trip encode/decode protobuf Sound Sticker gagal.');
    }
  } catch (err) {
    errors.push(`Protobuf round-trip error: ${err instanceof Error ? err.message : String(err)}`);
  }

  let relayMediaTypePatched = false;
  let reportingField134Patched = false;
  try {
    const relayPath = path.resolve(process.cwd(), 'node_modules/@whiskeysockets/baileys/lib/Socket/messages-send.js');
    if (fs.existsSync(relayPath)) {
      const relaySrc = fs.readFileSync(relayPath, 'utf8');
      relayMediaTypePatched = relaySrc.includes('getMediaType(normalizeMessageContent(message) || message)');
    }
    const reportPath = path.resolve(
      process.cwd(),
      'node_modules/@whiskeysockets/baileys/lib/Utils/reporting-utils.js'
    );
    if (fs.existsSync(reportPath)) {
      const reportSrc = fs.readFileSync(reportPath, 'utf8');
      reportingField134Patched = reportSrc.includes('f: 134');
    }
  } catch {
    // Ignore file check error in bundled environments
  }

  return {
    ok:
      errors.length === 0 &&
      nativeProtoField134 &&
      stickerAudioField26 &&
      normalizeUnwrapsField134 &&
      roundTripVerified,
    baileysVersion,
    nativeProtoField134,
    stickerAudioField26,
    stickerFlagsField24,
    stickerEmojiField25,
    normalizeUnwrapsField134,
    relayMediaTypePatched,
    reportingField134Patched,
    roundTripVerified,
    encodedByteLength,
    errors,
  };
}

export function inspectSoundStickerSupport(
  soundStickersEnabled: boolean,
  allowFallback: boolean = appConfig.soundStickerAllowFallback
): SoundStickerCompatibility {
  const verification = verifyNativeSoundStickerEngine();
  const cfgValidation = validateSoundStickerConfig(appConfig);
  const effectiveAllowFallback = Boolean(allowFallback);
  const effectiveNativeOnly = appConfig.soundStickerNativeOnly && !effectiveAllowFallback;

  let activeMode: SoundStickerCompatibility['activeMode'];
  let notes: string;

  if (!soundStickersEnabled) {
    activeMode = effectiveAllowFallback ? 'fallback_sticker_plus_audio' : 'disabled';
    notes = effectiveAllowFallback
      ? 'Sound Sticker native dinonaktifkan secara manual; fallback manual stiker + audio terpisah aktif.'
      : 'Fitur Sound Sticker sedang dinonaktifkan pada konfigurasi bot.';
  } else if (!verification.ok) {
    activeMode = effectiveAllowFallback ? 'fallback_sticker_plus_audio' : 'incompatible';
    notes = `Skema Sound Sticker native Baileys belum siap: ${verification.errors.join(' ')}`;
  } else {
    activeMode = 'native_field_134';
    notes =
      `Native Sound Sticker aktif pada Baileys ${verification.baileysVersion}: ` +
      `Message field 134 (soundStickerMessage) → field 1 → StickerMessage fields 24/25/26 (embedded audioMessage ${appConfig.soundStickerAudioMimetype}).`;
  }

  return {
    baileysVersion: verification.baileysVersion,
    nativeProtoField134: verification.nativeProtoField134,
    stickerAudioField26: verification.stickerAudioField26,
    normalizeUnwrapsField134: verification.normalizeUnwrapsField134,
    roundTripVerified: verification.roundTripVerified,
    experimentalWireEncoderReady: verification.roundTripVerified,
    configuredEnabled: soundStickersEnabled,
    nativeOnly: effectiveNativeOnly,
    allowFallback: effectiveAllowFallback,
    activeMode,
    configValid: cfgValidation.valid,
    configErrors: cfgValidation.errors,
    notes,
  };
}
