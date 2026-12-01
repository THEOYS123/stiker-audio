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
  decodeExperimentalField134Wrapper,
  encodeExperimentalField134Wrapper,
  inspectSoundStickerSupport,
} = await import('../src/server/bot/soundStickerAdapter');
const {
  classifyDisconnectAction,
  createBaileysLogger,
  isStreamRestart515Log,
} = await import('../src/server/bot/connectionManager');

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

test('Sound Sticker experimental Field 134 protobuf encoder round-trips cleanly', () => {
  const compat = inspectSoundStickerSupport(false);
  assert.equal(compat.baileysVersion, '7.0.0');
  assert.equal(compat.nativeProtoField134, false);
  assert.equal(compat.experimentalWireEncoderReady, true);

  const wire = encodeExperimentalField134Wrapper(
    {
      url: 'https://mmg.whatsapp.net/v/sticker.enc',
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isAnimated: true,
    },
    {
      url: 'https://mmg.whatsapp.net/v/audio.enc',
      mimetype: 'audio/ogg; codecs=opus',
      seconds: 4,
      ptt: false,
    }
  );

  const decoded = decodeExperimentalField134Wrapper(wire);
  assert.equal(decoded.fieldNumber, 134);
  assert.equal(decoded.stickerMessage?.mimetype, 'image/webp');
  assert.equal(decoded.stickerMessage?.isAnimated, true);
  assert.equal(decoded.audioMessage?.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(decoded.audioMessage?.seconds, 4);
});

test('Media Engine converts real PNG -> 512x512 WebP, real MP4 -> Animated WebP, and audio -> OGG/Opus', async () => {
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
    'color=c=cyan:s=320x240:d=1.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1.5',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    synthMp4,
  ]);

  const mp4Buf = fs.readFileSync(synthMp4);
  const animRes = await videoToAnimatedWebp(mp4Buf, { durationSeconds: 2 });
  assert.equal(animRes.hasOriginalAudio, true);
  assert.equal(animRes.webpBuffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(animRes.webpBuffer.toString('ascii', 8, 12), 'WEBP');

  const opusRes = await audioToOpus(mp4Buf, { maxDurationSeconds: 2 });
  assert.equal(opusRes.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(opusRes.codec, 'opus');
  assert.equal(opusRes.opusBuffer.toString('ascii', 0, 4), 'OggS');

  const opusCheckFile = path.join(testRoot, 'verify.ogg');
  fs.writeFileSync(opusCheckFile, opusRes.opusBuffer);
  const probedOpus = await probeMediaStream(opusCheckFile);
  assert.equal(probedOpus.hasVideo, false);
  assert.equal(probedOpus.hasAudio, true);
  assert.equal(probedOpus.audioCodec, 'opus');

  // Ensure TEMP_DIR has zero leftover files
  const leftovers = fs.existsSync(process.env.TEMP_DIR!) ? fs.readdirSync(process.env.TEMP_DIR!) : [];
  assert.equal(leftovers.length, 0);
});

test('Baileys 515 stream restart handling downgrades expected 515 log noise and triggers clean restart action', () => {
  assert.equal(
    isStreamRestart515Log({ fullErrorNode: { tag: 'stream:error', attrs: { code: '515' } } }, 'stream errored out'),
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

  const events: Array<{ level: string; msg?: string }> = [];
  const fakeBase = {
    level: 'info',
    child() {
      return fakeBase;
    },
    trace(_o: unknown, msg?: string) {
      events.push({ level: 'trace', msg });
    },
    debug(_o: unknown, msg?: string) {
      events.push({ level: 'debug', msg });
    },
    info(_o: unknown, msg?: string) {
      events.push({ level: 'info', msg });
    },
    warn(_o: unknown, msg?: string) {
      events.push({ level: 'warn', msg });
    },
    error(_o: unknown, msg?: string) {
      events.push({ level: 'error', msg });
    },
  };

  const adaptedChild = createBaileysLogger(fakeBase).child({ module: 'sub' });
  adaptedChild.error(
    { fullErrorNode: { tag: 'stream:error', attrs: { code: '515' } } },
    'stream errored out'
  );
  adaptedChild.error({ err: 'boom' }, 'real socket failure');

  assert.equal(events.length, 2);
  assert.equal(events[0].level, 'info');
  assert.equal(events[1].level, 'error');
  assert.equal(events[1].msg, 'real socket failure');
});
