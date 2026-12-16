import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

// Point test DB and temp directories to an isolated temporary folder before importing server modules
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-sound-bot-test-'));
process.env.DATA_DIR = path.join(testRoot, 'data');
process.env.AUTH_DIR = path.join(testRoot, 'data', 'auth');
process.env.TEMP_DIR = path.join(testRoot, 'tmp');
process.env.OWNER_JID = '628111111111@s.whatsapp.net';

const { assertSafePublicUrl, isPrivateOrReservedIp } = await import('../src/server/media/security');
const { extractFirstUrl, isTikTokUrl, mediaDownloader } = await import('../src/server/media/tiktokProvider');
const { renderTemplatePlaceholders } = await import('../src/server/services/configService');
const {
  addAdmin,
  hasPermission,
  listAdmins,
  removeAdmin,
  setAdminPermissions,
} = await import('../src/server/services/adminService');
const {
  completeStickerJob,
  createStickerJob,
  exportUsersCsv,
  setAnnouncementOptIn,
  upsertUserInteraction,
} = await import('../src/server/services/userService');
const { cancelBroadcast, countEligibleRecipients, createDraftBroadcast } = await import(
  '../src/server/services/broadcastService'
);
const { sessionManager } = await import('../src/server/services/sessionService');
const {
  audioToOpus,
  imageToWebpSticker,
  probeMediaCapabilities,
  probeMediaStream,
  videoToAnimatedWebp,
} = await import('../src/server/media/mediaProcessor');
const {
  inspectSoundStickerSupport,
  verifyNativeSoundStickerEngine,
} = await import('../src/services/soundSticker/soundSticker.compatibility');
const {
  buildNativeSoundStickerMessage,
  decodeSoundStickerProtobuf,
  encodeSoundStickerProtobuf,
  extractSoundStickerParts,
  wrapSoundStickerInDeviceSentMessage,
} = await import('../src/services/soundSticker/soundSticker.protobuf');
const {
  SoundStickerEngineError,
  validateOpusAudioBuffer,
  validateUploadedSoundStickerMedia,
  validateWebpStickerBuffer,
} = await import('../src/services/soundSticker/soundSticker.validator');
const { encodeSoundStickerAssets } = await import('../src/services/soundSticker/soundSticker.encoder');
const { sendNativeSoundSticker } = await import('../src/services/soundSticker/soundSticker.sender');
const { processAndSendSoundSticker, USER_NATIVE_FAILURE_MESSAGE } = await import(
  '../src/services/soundSticker/soundSticker.service'
);
const { getStickerJobById } = await import('../src/server/services/userService');
const { listBugReports } = await import('../src/server/services/bugReportService');
const { generateWAMessageFromContent, getContentType, normalizeMessageContent } = await import('@whiskeysockets/baileys');
const {
  classifyDisconnectAction,
  classifyTransactionRollbackLog,
  createBaileysLogger,
  isAppStateMissingKeyLog,
  isNewsletterAckErrorLog,
  isStreamRestart515Log,
  isTransientDecryptErrorLog,
} = await import('../src/server/bot/connectionManager');
const { handleIncomingMessages } = await import('../src/server/bot/messageHandler');

test.after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

test('SSRF security blocks loopback, cloud metadata, private IPs, and non-HTTP schemes', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('10.12.0.5'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  await assert.rejects(() => assertSafePublicUrl('http://127.0.0.1:3000/secret'));
  await assert.rejects(() => assertSafePublicUrl('http://localhost/admin'));
  await assert.rejects(() => assertSafePublicUrl('http://169.254.169.254/latest/meta-data/'));
  await assert.rejects(() => assertSafePublicUrl('file:///etc/passwd'));

  const valid = await assertSafePublicUrl('https://www.tiktok.com/@creator/video/123456789');
  assert.equal(valid.hostname, 'www.tiktok.com');
});

test('TikTok & modular video URL detection works', () => {
  assert.equal(isTikTokUrl('https://www.tiktok.com/@user/video/1234567890'), true);
  assert.equal(isTikTokUrl('https://vt.tiktok.com/ZS12345/'), true);
  assert.equal(isTikTokUrl('https://example.com/page'), false);
  assert.equal(extractFirstUrl('cek video ini https://www.tiktok.com/@a/video/1 ya'), 'https://www.tiktok.com/@a/video/1');
  assert.equal(mediaDownloader.isSupportedUrl('https://cdn.example.com/clip.mp4'), true);
});

test('Welcome template placeholders interpolate safely with missing values', () => {
  const rendered = renderTemplatePlaceholders('Halo {pushName} ({phone}) di {botName} v{version}', {
    pushName: null,
    phone: '628123',
    botName: 'STICKER SOUND BOT',
    version: '1.0.0',
  });
  assert.equal(rendered, 'Halo Kak (628123) di STICKER SOUND BOT v1.0.0');
});

test('Multi-admin RBAC supports unlimited admins, granular permissions, and Owner protection', () => {
  const initialAdmins = listAdmins();
  assert.equal(initialAdmins.some((a) => a.role === 'OWNER' && a.phone === '628111111111'), true);
  assert.equal(hasPermission('628111111111', 'MANAGE_ADMINS'), true);

  // Add 4 third-party admins (proving no 2-3 admin limit)
  const phones = ['628222222201', '628222222202', '628222222203', '628222222204'];
  for (const p of phones) {
    const res = addAdmin({
      phoneOrJid: p,
      permissions: ['VIEW_USERS'],
      actorJid: '628111111111@s.whatsapp.net',
      actorPhone: '628111111111',
    });
    assert.equal(res.ok, true);
  }
  assert.ok(listAdmins().length >= 5);
  assert.equal(hasPermission('628222222201', 'VIEW_USERS'), true);
  assert.equal(hasPermission('628222222201', 'SEND_BROADCAST'), false);

  // Live permission update without restart
  const permRes = setAdminPermissions({
    phoneOrJid: '628222222201',
    permissions: ['VIEW_USERS', 'SEND_BROADCAST'],
    actorJid: '628111111111@s.whatsapp.net',
    actorPhone: '628111111111',
  });
  assert.equal(permRes.ok, true);
  assert.equal(hasPermission('628222222201', 'SEND_BROADCAST'), true);

  // Cannot remove OWNER
  const delOwner = removeAdmin({
    phoneOrJid: '628111111111',
    actorJid: '628222222201@s.whatsapp.net',
    actorPhone: '628222222201',
  });
  assert.equal(delOwner.ok, false);

  // Remove normal admin immediately revokes access
  const delAdmin = removeAdmin({
    phoneOrJid: '628222222201',
    actorJid: '628111111111@s.whatsapp.net',
    actorPhone: '628111111111',
  });
  assert.equal(delAdmin.ok, true);
  assert.equal(hasPermission('628222222201', 'VIEW_USERS'), false);
});

test('User registration, job recording, opt-in/out, broadcast draft, and formula-safe CSV work', () => {
  const { user: u1 } = upsertUserInteraction({
    jid: '628333333301@s.whatsapp.net',
    pushName: '=CMD("calc")',
    incrementUsage: true,
  });
  const { user: u2 } = upsertUserInteraction({
    jid: '628333333302@s.whatsapp.net',
    pushName: 'Budi',
    incrementUsage: true,
  });

  const job = createStickerJob({
    userId: u1.id,
    inputType: 'image',
    sourceType: 'whatsapp_image',
    outputType: 'static_sticker',
    soundEnabled: false,
  });
  completeStickerJob({
    jobId: job.jobId,
    status: 'SUCCESS',
    outputFileSize: 12000,
    dimensions: '512x512',
    processingTimeMs: 140,
  });

  const csv = exportUsersCsv();
  assert.ok(csv.includes("'=CMD"));

  setAnnouncementOptIn(u2.jid, false);
  const eligible = countEligibleRecipients();
  assert.equal(eligible, 1);

  const { broadcast, targetCount } = createDraftBroadcast({
    message: 'Pengumuman Pembaruan',
    createdBy: '628111111111',
  });
  assert.equal(targetCount, 1);
  assert.equal(broadcast.status, 'PENDING_CONFIRMATION');
  const canceled = cancelBroadcast(broadcast.broadcastId);
  assert.equal(canceled.ok, true);
});

test('Session manager correlates quoted reply IDs and cleans up', () => {
  sessionManager.set({
    userJid: '628555@s.whatsapp.net',
    chatJid: '628555@s.whatsapp.net',
    stage: 'AWAITING_AUDIO_FOR_VIDEO',
    promptMessageId: 'MSG-QUOTED-123',
    ttlSeconds: 60,
  });

  const match = sessionManager.findByPromptMessageId(
    '628555@s.whatsapp.net',
    '628555@s.whatsapp.net',
    'MSG-QUOTED-123'
  );
  assert.ok(match);
  assert.equal(match?.stage, 'AWAITING_AUDIO_FOR_VIDEO');

  const mismatch = sessionManager.findByPromptMessageId(
    '628555@s.whatsapp.net',
    '628555@s.whatsapp.net',
    'OTHER-ID'
  );
  assert.equal(mismatch, null);
  sessionManager.clear('628555@s.whatsapp.net', '628555@s.whatsapp.net');
});

test('Native Sound Sticker Baileys Field 134 & StickerMessage Field 24/25/26 protobuf round-trips cleanly', () => {
  const verification = verifyNativeSoundStickerEngine();
  assert.equal(verification.ok, true, `Engine errors: ${verification.errors.join(', ')}`);
  assert.equal(verification.baileysVersion, '7.0.0');
  assert.equal(verification.nativeProtoField134, true);
  assert.equal(verification.stickerAudioField26, true);
  assert.equal(verification.stickerFlagsField24, true);
  assert.equal(verification.stickerEmojiField25, true);
  assert.equal(verification.normalizeUnwrapsField134, true);
  assert.equal(verification.relayMediaTypePatched, true);
  assert.equal(verification.reportingField134Patched, true);
  assert.equal(verification.roundTripVerified, true);

  const compat = inspectSoundStickerSupport(true, false);
  assert.equal(compat.activeMode, 'native_field_134');
  assert.equal(compat.allowFallback, false);
  assert.equal(compat.nativeOnly, true);
  assert.equal(compat.configValid, true);

  const payload = buildNativeSoundStickerMessage({
    stickerMessage: {
      url: 'https://mmg.whatsapp.net/o1/v/sticker.enc',
      directPath: '/o1/v/sticker.enc',
      mediaKey: Buffer.alloc(32, 1),
      fileSha256: Buffer.alloc(32, 2),
      fileEncSha256: Buffer.alloc(32, 3),
      fileLength: 24576,
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isAnimated: true,
    },
    audioMessage: {
      url: 'https://mmg.whatsapp.net/o1/v/audio.enc',
      directPath: '/o1/v/audio.enc',
      mediaKey: Buffer.alloc(32, 4),
      fileSha256: Buffer.alloc(32, 5),
      fileEncSha256: Buffer.alloc(32, 6),
      fileLength: 8192,
      mimetype: 'audio/ogg; codecs=opus',
      seconds: 4,
      ptt: false,
    },
    soundStickerFlags: 0,
    emoji: '🎵',
  });

  const wire = encodeSoundStickerProtobuf(payload);
  assert.ok(wire.length > 0);
  const decoded = decodeSoundStickerProtobuf(wire);
  assert.equal(getContentType(decoded), 'soundStickerMessage');

  const normalized = normalizeMessageContent(decoded);
  assert.equal(normalized ? getContentType(normalized) : undefined, 'stickerMessage');

  const parts = extractSoundStickerParts(decoded);
  assert.equal(parts.isNativeSoundSticker, true);
  assert.equal(parts.outerField134Present, true);
  assert.equal(parts.soundStickerFlags, 0);
  assert.equal(parts.emoji, '🎵');
  assert.equal(parts.stickerMessage?.mimetype, 'image/webp');
  assert.equal(parts.stickerMessage?.isAnimated, true);
  assert.equal(parts.audioMessage?.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(parts.audioMessage?.ptt, false);
  assert.equal(Number(parts.audioMessage?.seconds), 4);

  // Verify DeviceSentMessage wrapping preserves Field 134 + embedded audioMessage
  const deviceWrapped = wrapSoundStickerInDeviceSentMessage(decoded, '628999999999@s.whatsapp.net');
  const deviceWire = encodeSoundStickerProtobuf(deviceWrapped);
  const deviceDecoded = decodeSoundStickerProtobuf(deviceWire);
  const innerAfterDevice = deviceDecoded.deviceSentMessage?.message;
  const innerParts = extractSoundStickerParts(innerAfterDevice);
  assert.equal(innerParts.isNativeSoundSticker, true);
  assert.equal(innerParts.audioMessage?.mimetype, 'audio/ogg; codecs=opus');

  // Verify generateWAMessageFromContent preserves quoted contextInfo and outer field 134
  const waMsg = generateWAMessageFromContent('628999999999@s.whatsapp.net', payload, {
    userJid: '628111111111@s.whatsapp.net',
  });
  assert.ok(waMsg.message?.soundStickerMessage?.message?.stickerMessage?.audioMessage);
});

test('Media Engine converts real PNG -> 512x512 WebP, real MP4 -> Animated WebP + OGG/Opus (1-pass & 2-pass), and image+audio sync', async () => {
  const caps = await probeMediaCapabilities();
  assert.equal(caps.ffmpegAvailable, true);
  assert.equal(caps.libwebpAnim, true);
  assert.equal(caps.libopus, true);
  assert.equal(caps.sharpAvailable, true);

  // 1. Static PNG -> 512x512 WebP with EXIF
  const pngBuf = await sharp({
    create: { width: 200, height: 100, channels: 4, background: { r: 34, g: 197, b: 94, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const staticRes = await imageToWebpSticker(pngBuf, { packName: 'TestPack' });
  assert.equal(staticRes.webpBuffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(staticRes.webpBuffer.toString('ascii', 8, 12), 'WEBP');
  assert.ok(staticRes.webpBuffer.includes(Buffer.from('EXIF')));
  const meta = await sharp(staticRes.webpBuffer).metadata();
  assert.equal(meta.width, 512);
  assert.equal(meta.height, 512);

  // 2. Real synthetic MP4 (video + sine audio) -> Animated WebP (no audio) + OGG/Opus (no video)
  const synthMp4 = path.join(testRoot, 'synth.mp4');
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=cyan:s=320x240:d=2.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2.0',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    synthMp4,
  ]);

  const mp4Buf = fs.readFileSync(synthMp4);
  const animRes = await videoToAnimatedWebp(mp4Buf, { durationSeconds: 2 });
  assert.equal(animRes.hasOriginalAudio, true);
  const webpCheck = await validateWebpStickerBuffer(animRes.webpBuffer, { requireAnimated: true });
  assert.equal(webpCheck.width, 512);
  assert.equal(webpCheck.height, 512);
  assert.equal(webpCheck.isAnimated, true);
  assert.equal(webpCheck.hasExif, true);

  // Two-pass WAV -> Opus verification
  const opusTwoPass = await audioToOpus(mp4Buf, { maxDurationSeconds: 2, twoPass: true });
  assert.equal(opusTwoPass.mimetype, 'audio/ogg; codecs=opus');
  const opusCheck = await validateOpusAudioBuffer(opusTwoPass.opusBuffer, { maxSeconds: 2 });
  assert.equal(opusCheck.codec, 'opus');
  assert.ok(opusCheck.durationSeconds > 0);

  // Unified encoder for video & image_audio
  const encodedVideo = await encodeSoundStickerAssets({
    inputType: 'video',
    mediaBuffer: mp4Buf,
    packName: 'SoundPack',
  });
  assert.ok(encodedVideo.webpSizeBytes <= 1_000_000);
  assert.equal(encodedVideo.audioMimetype, 'audio/ogg; codecs=opus');

  const encodedImgAudio = await encodeSoundStickerAssets({
    inputType: 'image_audio',
    mediaBuffer: pngBuf,
    audioBuffer: opusTwoPass.opusBuffer,
    packName: 'SoundPack',
  });
  const imgWebpCheck = await validateWebpStickerBuffer(encodedImgAudio.webpBuffer, { requireAnimated: true });
  assert.equal(imgWebpCheck.isAnimated, true);
  assert.equal(encodedImgAudio.opusBuffer.toString('ascii', 0, 4), 'OggS');

  const opusCheckFile = path.join(testRoot, 'verify.ogg');
  fs.writeFileSync(opusCheckFile, encodedVideo.opusBuffer);
  const probedOpus = await probeMediaStream(opusCheckFile);
  assert.equal(probedOpus.hasVideo, false);
  assert.equal(probedOpus.hasAudio, true);
  assert.equal(probedOpus.audioCodec, 'opus');

  // Ensure TEMP_DIR has zero leftover files
  const leftovers = fs.existsSync(process.env.TEMP_DIR!) ? fs.readdirSync(process.env.TEMP_DIR!) : [];
  assert.equal(leftovers.length, 0);
});

test('sendNativeSoundSticker relays ONE Field-134 message and fails strictly without fallback when relay breaks', async () => {
  // Generate valid animated WebP + Opus buffers
  const synthMp4 = path.join(testRoot, 'sender-test.mp4');
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=magenta:s=240x240:d=1.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=520:duration=1.5',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    synthMp4,
  ]);
  const mp4Buf = fs.readFileSync(synthMp4);
  const encoded = await encodeSoundStickerAssets({
    inputType: 'video',
    mediaBuffer: mp4Buf,
    packName: 'SenderTest',
  });

  const uploadCalls: Array<{ mediaType: string }> = [];
  const relayCalls: Array<{ jid: string; message: Record<string, unknown> }> = [];
  const sendMessageCalls: Array<{ jid: string; content: unknown }> = [];

  const mockSock = {
    user: { id: '628111111111@s.whatsapp.net' },
    async waUploadToServer(_filePath: string, opts: { mediaType: string }) {
      uploadCalls.push({ mediaType: opts.mediaType });
      return {
        mediaUrl: `https://mmg.whatsapp.net/o1/v/${opts.mediaType}.enc`,
        directPath: `/o1/v/${opts.mediaType}.enc`,
        meta_hmac: undefined,
      };
    },
    async relayMessage(jid: string, message: Record<string, unknown>) {
      relayCalls.push({ jid, message });
      return 'RELAY-ID-1';
    },
    async sendMessage(jid: string, content: unknown) {
      sendMessageCalls.push({ jid, content });
      return { key: { id: 'TEXT-ID-1' } };
    },
  } as unknown as import('@whiskeysockets/baileys').WASocket;

  const result = await sendNativeSoundSticker({
    sock: mockSock,
    jid: '628333333301@s.whatsapp.net',
    webpBuffer: encoded.webpBuffer,
    opusBuffer: encoded.opusBuffer,
    durationSeconds: encoded.durationSeconds,
    allowFallback: false,
    nativeOnly: true,
  });

  assert.equal(result.deliveredMode, 'native_field_134');
  assert.equal(uploadCalls.length, 2);
  assert.equal(uploadCalls[0].mediaType, 'sticker');
  assert.equal(uploadCalls[1].mediaType, 'audio');
  // CRITICAL: Exactly ONE relayMessage call and ZERO separate sendMessage calls
  assert.equal(relayCalls.length, 1);
  assert.equal(sendMessageCalls.length, 0);

  const relayedParts = extractSoundStickerParts(relayCalls[0].message);
  assert.equal(relayedParts.isNativeSoundSticker, true);
  assert.equal(relayedParts.audioMessage?.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(relayedParts.audioMessage?.ptt, false);
  validateUploadedSoundStickerMedia(relayedParts.stickerMessage, relayedParts.audioMessage);

  // Failure path: relay throws -> strict no-fallback MUST NOT call sendMessage(sticker)
  const failingSock = {
    ...mockSock,
    async relayMessage() {
      throw new Error('simulated wire failure');
    },
  } as unknown as import('@whiskeysockets/baileys').WASocket;

  await assert.rejects(
    () =>
      sendNativeSoundSticker({
        sock: failingSock,
        jid: '628333333301@s.whatsapp.net',
        webpBuffer: encoded.webpBuffer,
        opusBuffer: encoded.opusBuffer,
        durationSeconds: encoded.durationSeconds,
        allowFallback: false,
        nativeOnly: true,
      }),
    (err: unknown) => err instanceof SoundStickerEngineError
  );
  assert.equal(sendMessageCalls.length, 0);

  // Full service failure integration: marks job FAILED, records bug report, sends user failure notice ONLY (no plain sticker)
  const { user: u1 } = upsertUserInteraction({
    jid: '628333333301@s.whatsapp.net',
    incrementUsage: false,
  });
  const failJob = createStickerJob({
    userId: u1.id,
    inputType: 'video',
    sourceType: 'whatsapp_video',
    outputType: 'sound_sticker',
    soundEnabled: true,
  });

  const serviceMessages: Array<{ content: { text?: string; sticker?: unknown } }> = [];
  const serviceFailSock = {
    ...failingSock,
    async sendMessage(_jid: string, content: { text?: string; sticker?: unknown }) {
      serviceMessages.push({ content });
      return { key: { id: 'ERR-MSG-1' } };
    },
  } as unknown as import('@whiskeysockets/baileys').WASocket;

  const ok = await processAndSendSoundSticker({
    sock: serviceFailSock,
    chatJid: '628333333301@s.whatsapp.net',
    senderJid: '628333333301@s.whatsapp.net',
    userId: u1.id,
    job: failJob,
    startedAt: Date.now(),
    inputType: 'video',
    mediaBuffer: mp4Buf,
    botName: 'STICKER SOUND BOT',
    soundStickersEnabled: true,
    allowFallback: false,
  });

  assert.equal(ok, false);
  const storedJob = getStickerJobById(failJob.jobId);
  assert.equal(storedJob?.status, 'FAILED');
  assert.equal(serviceMessages.length, 1);
  assert.equal(serviceMessages[0].content.text, USER_NATIVE_FAILURE_MESSAGE);
  assert.equal(serviceMessages[0].content.sticker, undefined);
  const bugReports = listBugReports({ userId: u1.id, limit: 10 });
  assert.ok(bugReports.some((b) => b.relatedJobId === failJob.jobId));
});

test('Baileys 515 stream restart handling downgrades expected 515 log noise and triggers clean restart action', () => {
  assert.equal(
    isStreamRestart515Log({ fullErrorNode: { tag: 'stream:error', attrs: { code: '515' } } }, 'stream errored out'),
    true
  );
  assert.equal(
    isStreamRestart515Log(
      { trace: 'Error: Stream Errored (restart required)\n    at WebSocketClient.<anonymous>' },
      'connection errored'
    ),
    true
  );
  assert.equal(
    isStreamRestart515Log({ fullErrorNode: { tag: 'stream:error', attrs: { code: '503' } } }, 'stream errored out'),
    false
  );

  assert.equal(classifyDisconnectAction(515, false), 'restart_required');
  assert.equal(classifyDisconnectAction(401, false), 'logout');
  assert.equal(classifyDisconnectAction(515, true), 'intentional_stop');
  assert.equal(classifyDisconnectAction(428, false), 'reconnect');

  const events: Array<{ level: string; obj: unknown; msg?: string }> = [];
  const fakeBase = {
    level: 'info',
    child() {
      return fakeBase;
    },
    trace(o: unknown, msg?: string) {
      events.push({ level: 'trace', obj: o, msg });
    },
    debug(o: unknown, msg?: string) {
      events.push({ level: 'debug', obj: o, msg });
    },
    info(o: unknown, msg?: string) {
      events.push({ level: 'info', obj: o, msg });
    },
    warn(o: unknown, msg?: string) {
      events.push({ level: 'warn', obj: o, msg });
    },
    error(o: unknown, msg?: string) {
      events.push({ level: 'error', obj: o, msg });
    },
  };

  const adaptedChild = createBaileysLogger(fakeBase).child({ module: 'sub' });
  adaptedChild.error(
    { fullErrorNode: { tag: 'stream:error', attrs: { code: '515' } } },
    'stream errored out'
  );
  adaptedChild.info(
    { trace: 'Error: Stream Errored (restart required)\n    at WebSocketClient.<anonymous>' },
    'connection errored'
  );
  adaptedChild.info(
    { trace: 'Error: Connection Terminated\n    at WebSocketClient.<anonymous>' },
    'connection errored'
  );
  adaptedChild.error({ err: 'boom' }, 'real socket failure');

  assert.equal(events.length, 4);
  assert.equal(events[0].level, 'info');
  assert.equal(events[1].level, 'info');
  assert.equal(events[1].msg, 'WhatsApp connection cycling for required stream restart (code 515)');
  assert.equal((events[1].obj as Record<string, unknown>).trace, undefined);
  assert.equal(events[2].level, 'info');
  assert.equal((events[2].obj as Record<string, unknown>).trace, undefined);
  assert.equal(events[3].level, 'error');
  assert.equal(events[3].msg, 'real socket failure');
});

test('Baileys app-state missing-key logs strip noisy Error stacks while keeping clean sync status', () => {
  const sampleLog = {
    name: 'critical_block',
    attempt: 2,
    version: 0,
    statusCode: 500,
    errorType: 'Error',
    error: 'Error: failed to find key "AAAAAHD0" to decode mutation\n    at getKey',
  };
  assert.equal(isAppStateMissingKeyLog(sampleLog, 'critical_block blocked on missing key from v0, parking after 2 attempts'), true);
  assert.equal(isAppStateMissingKeyLog({ err: 'other error' }, 'something else'), false);

  const events: Array<{ level: string; obj: Record<string, unknown>; msg?: string }> = [];
  const fakeBase = {
    level: 'info',
    child() {
      return fakeBase;
    },
    trace() {},
    debug() {},
    info(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'info', obj: o, msg });
    },
    warn(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'warn', obj: o, msg });
    },
    error(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'error', obj: o, msg });
    },
  };

  const adapted = createBaileysLogger(fakeBase);
  adapted.info({ ...sampleLog, attempt: 1 }, 'regular blocked on missing key from v0, retrying with snapshot');
  adapted.warn(sampleLog, 'critical_block blocked on missing key from v0, parking after 2 attempts');

  assert.equal(events.length, 2);
  assert.equal(events[0].level, 'info');
  assert.equal(events[0].obj.error, undefined);
  assert.equal(events[0].obj.statusCode, undefined);
  assert.equal(events[0].obj.collection, 'critical_block');
  assert.equal(events[1].level, 'info');
  assert.equal(events[1].obj.parked, true);
  assert.equal(events[1].obj.error, undefined);
});

test('Baileys newsletter ack 401, group skmsg no-session decrypt, and transaction rollback logs are handled cleanly', () => {
  const newsletterWarn = {
    attrs: {
      from: '120363399939365008@newsletter',
      class: 'message',
      id: '3EB0817F7B4D904AC81740',
      error: '401',
    },
  };
  assert.equal(isNewsletterAckErrorLog(newsletterWarn, 'received error in ack'), true);
  assert.equal(
    isNewsletterAckErrorLog({ attrs: { from: '628123@s.whatsapp.net', error: '401' } }, 'received error in ack'),
    false
  );

  const decryptErrLog = {
    key: {
      remoteJid: '120363432528184043@g.us',
      fromMe: false,
      id: 'AC5ED66B1632F1FFC0B3DEABF6964F7D',
      participant: '270312809693321@lid',
    },
    err: new Error('No session found to decrypt message'),
    messageType: 'skmsg',
    sender: '120363432528184043@g.us',
    author: '270312809693321@lid',
  };
  assert.equal(isTransientDecryptErrorLog(decryptErrLog, 'failed to decrypt message'), true);
  assert.equal(
    isTransientDecryptErrorLog({ err: new Error('Unknown e2e type: foo') }, 'failed to decrypt message'),
    false
  );

  assert.deepEqual(
    classifyTransactionRollbackLog({ error: new Error('No session found to decrypt message') }, 'transaction failed, rolling back'),
    { transient: true, reason: 'No session found to decrypt message' }
  );
  assert.deepEqual(
    classifyTransactionRollbackLog({ error: new Error('ENOSPC: no space left on device') }, 'transaction failed, rolling back'),
    { transient: false, reason: 'ENOSPC: no space left on device' }
  );

  const events: Array<{ level: string; obj: Record<string, unknown>; msg?: string }> = [];
  const fakeBase = {
    level: 'info',
    child() {
      return fakeBase;
    },
    trace() {},
    debug() {},
    info(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'info', obj: o, msg });
    },
    warn(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'warn', obj: o, msg });
    },
    error(o: Record<string, unknown>, msg?: string) {
      events.push({ level: 'error', obj: o, msg });
    },
  };

  const adapted = createBaileysLogger(fakeBase);
  adapted.warn(newsletterWarn, 'received error in ack');
  adapted.error({ error: new Error('No session found to decrypt message') }, 'transaction failed, rolling back');
  adapted.error(decryptErrLog, 'failed to decrypt message');
  adapted.error({ error: new Error('ENOSPC: no space left on device') }, 'transaction failed, rolling back');
  adapted.error({ err: new Error('Unknown e2e type: foo') }, 'failed to decrypt message');

  assert.equal(events.length, 5);
  assert.equal(events[0].level, 'info');
  assert.equal(events[0].obj.from, '120363399939365008@newsletter');
  assert.equal(events[1].level, 'info');
  assert.equal(events[1].obj.reason, 'No session found to decrypt message');
  assert.equal(events[2].level, 'info');
  assert.equal(events[2].obj.messageType, 'skmsg');
  assert.equal(events[2].obj.err, undefined);
  assert.equal(events[3].level, 'error');
  assert.equal(events[3].obj.err, 'ENOSPC: no space left on device');
  assert.equal(events[4].level, 'error');
});

test('Incoming handler and broadcast service ignore @newsletter and @broadcast JIDs', async () => {
  const sentCalls: Array<{ jid: string }> = [];
  const mockSock = {
    user: { id: '628111111111@s.whatsapp.net' },
    async sendMessage(jid: string) {
      sentCalls.push({ jid });
      return { key: { id: 'SENT-1' } };
    },
  } as unknown as import('@whiskeysockets/baileys').WASocket;

  await handleIncomingMessages(mockSock, [
    {
      key: {
        remoteJid: '120363399939365008@newsletter',
        fromMe: false,
        id: 'NEWSLETTER-MSG-1',
      },
      message: { conversation: 'Channel update' },
    },
    {
      key: {
        remoteJid: 'status@broadcast',
        fromMe: false,
        id: 'STATUS-MSG-1',
      },
      message: { conversation: 'Status update' },
    },
  ]);

  assert.equal(sentCalls.length, 0);

  // Even if a newsletter JID somehow existed in users, broadcast service must exclude it
  upsertUserInteraction({
    jid: '120363399939365008@newsletter',
    incrementUsage: false,
  });
  const eligibleBefore = countEligibleRecipients();
  const { broadcast, targetCount } = createDraftBroadcast({
    message: 'Test Exclusion',
    createdBy: '628111111111',
  });
  assert.equal(targetCount, eligibleBefore);
  cancelBroadcast(broadcast.broadcastId);
});
