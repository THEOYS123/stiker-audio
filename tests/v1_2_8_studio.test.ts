import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import express from 'express';
import sharp from 'sharp';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';

const execFileAsync = promisify(execFile);

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-v128-test-'));
process.env.DATA_DIR = path.join(testRoot, 'data');
process.env.AUTH_DIR = path.join(testRoot, 'data', 'auth');
process.env.TEMP_DIR = path.join(testRoot, 'tmp');
process.env.OWNER_JID = '628111111111@s.whatsapp.net';

const { getDb } = await import('../src/server/db/database');
const { ensureInitialOwner } = await import('../src/server/services/adminService');
const { getBotConfig, updateBotConfig } = await import('../src/server/services/configService');
const {
  deleteSoundFavorite,
  listSoundFavorites,
  saveSoundFavorite,
  upsertUserInteraction,
} = await import('../src/server/services/userService');
const { handleIncomingMessages, setMediaBufferDownloader } = await import('../src/server/bot/messageHandler');
const { parseAudioEditCommand, parseCropArg } = await import('../src/server/bot/commandParser');
const {
  extractAudioFromVideo,
  generateAudioPreviewOpus,
  imageToWebpSticker,
  mixAudioTracksToOpus,
  probeMediaStream,
  processAudioWithEditor,
  videoToAnimatedWebp,
} = await import('../src/server/media/mediaProcessor');
const { extractSoundStickerParts } = await import('../src/services/soundSticker/soundSticker.protobuf');
const { providerRegistry } = await import('../src/services/providers/provider.registry');
const { createApiRouter } = await import('../src/server/routes/api');

getDb();
ensureInitialOwner();
providerRegistry.ensureSeeded();
updateBotConfig({
  cooldownSeconds: 0,
  mediaConfirmationEnabled: true,
  soundStickersEnabled: true,
  soundStickerNativeOnly: true,
  soundStickerAllowFallback: false,
  studioEnabled: true,
});

const mediaMap = new Map<string, Buffer>();
setMediaBufferDownloader(async (msg) => {
  const id = msg.key.id || '';
  const buf = mediaMap.get(id);
  if (!buf) {
    throw new Error(`Missing test media buffer for ${id}`);
  }
  return buf;
});

let video3sWithAudioBuf: Buffer;
let videoWithShortAudioBuf: Buffer;
let pngLandscapeBuf: Buffer;
let pngSquareBuf: Buffer;
let audio1sBuf: Buffer;
let audio2sBuf: Buffer;

test.before(async () => {
  fs.mkdirSync(path.join(testRoot, 'fixtures'), { recursive: true });
  const vid3Path = path.join(testRoot, 'fixtures', 'vid_3s.mp4');
  const vidShortAudioPath = path.join(testRoot, 'fixtures', 'vid_short_aud.mp4');
  const aud1Path = path.join(testRoot, 'fixtures', 'aud_1s.ogg');
  const aud2Path = path.join(testRoot, 'fixtures', 'aud_2s.ogg');

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=320x240:d=3.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=360:duration=3.0',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    vid3Path,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=teal:s=320x240:d=3.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=500:duration=1.0',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    vidShortAudioPath,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1.0',
    '-c:a',
    'libopus',
    aud1Path,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=660:duration=2.4',
    '-c:a',
    'libopus',
    aud2Path,
  ]);

  video3sWithAudioBuf = fs.readFileSync(vid3Path);
  videoWithShortAudioBuf = fs.readFileSync(vidShortAudioPath);
  audio1sBuf = fs.readFileSync(aud1Path);
  audio2sBuf = fs.readFileSync(aud2Path);

  pngLandscapeBuf = await sharp({
    create: { width: 400, height: 200, channels: 4, background: { r: 245, g: 158, b: 11, alpha: 1 } },
  })
    .png()
    .toBuffer();

  pngSquareBuf = await sharp({
    create: { width: 300, height: 300, channels: 4, background: { r: 59, g: 130, b: 246, alpha: 1 } },
  })
    .png()
    .toBuffer();
});

test.after(() => {
  setMediaBufferDownloader(null);
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function createMockSocket() {
  let msgSeq = 1;
  const sentMessages: Array<{ jid: string; content: Record<string, unknown>; quotedId?: string; id: string }> = [];
  const relayedMessages: Array<{ jid: string; message: Record<string, unknown>; messageId: string }> = [];
  const uploads: Array<{ mediaType: string }> = [];

  const sock = {
    user: { id: '628111111111@s.whatsapp.net' },
    async waUploadToServer(_filePath: string, opts: { mediaType: string }) {
      uploads.push({ mediaType: opts.mediaType });
      return {
        mediaUrl: `https://mmg.whatsapp.net/o1/v/${opts.mediaType}_${uploads.length}.enc`,
        directPath: `/o1/v/${opts.mediaType}_${uploads.length}.enc`,
        meta_hmac: undefined,
      };
    },
    async relayMessage(jid: string, message: Record<string, unknown>) {
      const messageId = `RELAY-128-${msgSeq++}`;
      relayedMessages.push({ jid, message, messageId });
      return messageId;
    },
    async sendMessage(jid: string, content: Record<string, unknown>, options?: { quoted?: WAMessage }) {
      const id = `BOT-128-${msgSeq++}`;
      sentMessages.push({
        jid,
        content,
        quotedId: options?.quoted?.key?.id ?? undefined,
        id,
      });
      return { key: { id, remoteJid: jid, fromMe: true } };
    },
  } as unknown as WASocket;

  return { sock, sentMessages, relayedMessages, uploads };
}

function makeTextMsg(senderJid: string, id: string, text: string, quotedId?: string): WAMessage {
  return {
    key: { remoteJid: senderJid, fromMe: false, id },
    pushName: 'StudioUser',
    message: quotedId
      ? { extendedTextMessage: { text, contextInfo: { stanzaId: quotedId } } }
      : { conversation: text },
  } as unknown as WAMessage;
}

function makeMediaMsg(
  senderJid: string,
  id: string,
  type: 'imageMessage' | 'videoMessage' | 'audioMessage',
  buf: Buffer,
  options: { ptt?: boolean; quotedId?: string } = {}
): WAMessage {
  mediaMap.set(id, buf);
  const contextInfo = options.quotedId ? { stanzaId: options.quotedId } : undefined;
  const message: Record<string, unknown> = {};
  if (type === 'imageMessage') {
    message.imageMessage = { mimetype: 'image/png', contextInfo };
  } else if (type === 'videoMessage') {
    message.videoMessage = { mimetype: 'video/mp4', seconds: 3, contextInfo };
  } else {
    message.audioMessage = { mimetype: 'audio/ogg; codecs=opus', ptt: Boolean(options.ptt), contextInfo };
  }
  return {
    key: { remoteJid: senderJid, fromMe: false, id },
    pushName: 'StudioUser',
    message,
  } as unknown as WAMessage;
}

test('v1.2.8 Smart Audio Editor & 5 Crop Modes (AUTO, FIT, FILL, CENTER, CIRCULAR) process media accurately', async () => {
  // Parser coverage
  assert.equal(parseCropArg('auto'), 'AUTO');
  assert.equal(parseCropArg('circular'), 'CIRCULAR');
  assert.equal(parseCropArg('bulat'), 'CIRCULAR');

  const trimCmd = parseAudioEditCommand('trim 00:00-00:02', 10);
  assert.equal(trimCmd.kind, 'patch');
  const volCmd = parseAudioEditCommand('volume 160', 10);
  assert.equal(volCmd.kind, 'patch');
  if (volCmd.kind === 'patch') assert.equal(volCmd.patch.volumePercent, 160);
  const loopCmd = parseAudioEditCommand('loop on', 10);
  assert.equal(loopCmd.kind, 'patch');
  const normCmd = parseAudioEditCommand('normalize on', 10);
  assert.equal(normCmd.kind, 'patch');
  const fadeCmd = parseAudioEditCommand('fade 0.4 0.6', 10);
  assert.equal(fadeCmd.kind, 'patch');
  assert.equal(parseAudioEditCommand('reset', 10).kind, 'reset');

  // Audio Editor FFmpeg processing: loop 1s audio -> >= 2.5s OGG/Opus with volume + normalize + fade
  const edited = await processAudioWithEditor(audio1sBuf, {
    maxDurationSeconds: 3,
    audioEdit: {
      volumePercent: 140,
      loopToFit: true,
      normalize: true,
      fadeInSeconds: 0.3,
      fadeOutSeconds: 0.3,
    },
  });
  assert.equal(edited.codec, 'opus');
  assert.ok(edited.durationSeconds >= 2.5, `Expected looped audio >= 2.5s, got ${edited.durationSeconds}`);

  // Extract audio from video cleanly (no video stream)
  const extracted = await extractAudioFromVideo(video3sWithAudioBuf, { maxDurationSeconds: 2 });
  assert.equal(extracted.codec, 'opus');
  const extPath = path.join(testRoot, 'extracted_check.ogg');
  fs.writeFileSync(extPath, extracted.opusBuffer);
  const extProbe = await probeMediaStream(extPath);
  assert.equal(extProbe.hasVideo, false);
  assert.equal(extProbe.hasAudio, true);
  assert.equal(extProbe.audioCodec, 'opus');

  // Mix two audio sources via FFmpeg amix
  const mixed = await mixAudioTracksToOpus(video3sWithAudioBuf, audio1sBuf, { maxDurationSeconds: 3 });
  assert.equal(mixed.codec, 'opus');
  assert.ok(mixed.opusBuffer.length > 200);

  // Audio preview helper
  const previewOpus = await generateAudioPreviewOpus(audio2sBuf, { trimStart: 0, trimEnd: 1.5 }, 5);
  assert.equal(previewOpus.codec, 'opus');
  assert.ok(previewOpus.durationSeconds <= 2.0);

  // 5 Crop Modes on Image (CIRCULAR has transparent corner pixel alpha=0, FIT/AUTO preserve 512x512)
  const circularRes = await imageToWebpSticker(pngSquareBuf, { cropMode: 'CIRCULAR' });
  const circularMeta = await sharp(circularRes.webpBuffer).metadata();
  assert.equal(circularMeta.width, 512);
  assert.equal(circularMeta.height, 512);
  assert.equal(circularMeta.hasAlpha, true);
  const cornerPixel = await sharp(circularRes.webpBuffer)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer();
  assert.equal(cornerPixel[3], 0, 'Expected CIRCULAR sticker top-left corner to be transparent');

  for (const mode of ['AUTO', 'FIT', 'FILL', 'CENTER'] as const) {
    const res = await imageToWebpSticker(pngLandscapeBuf, { cropMode: mode });
    const meta = await sharp(res.webpBuffer).metadata();
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
  }

  // Video animated WebP CIRCULAR mask
  const circularVid = await videoToAnimatedWebp(video3sWithAudioBuf, {
    durationSeconds: 1.5,
    cropMode: 'CIRCULAR',
    qualityPreset: 'SMALL',
  });
  const vidMeta = await sharp(circularVid.webpBuffer).metadata();
  assert.equal(vidMeta.width, 512);
  assert.equal(vidMeta.height, 512);
});

test('v1.2.8 Image + Sound Studio 6-step workflow extracts video audio, previews both assets, and sends 1 Native Sound Sticker', async () => {
  const userJid = '628771280001@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket();

  // Step 1: Enter Studio -> send image -> choose 2 (Stiker + Sound)
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-1', 'studio')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('IMAGE + SOUND STUDIO'));

  await handleIncomingMessages(sock, [makeMediaMsg(userJid, 'ST-IMG-1', 'imageMessage', pngLandscapeBuf)]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('1. *Stiker biasa*'));

  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-CH-2', '2')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('3. Video'));

  // Step 2: Choose 3 (Video) -> send video -> bot extracts audio ONLY (never sends standalone audio!)
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-SRC-3', '3')]);
  await handleIncomingMessages(sock, [makeMediaMsg(userJid, 'ST-VID-1', 'videoMessage', video3sWithAudioBuf)]);
  assert.equal(
    sentMessages.some((m) => Boolean(m.content.audio)),
    false,
    'Video extraction during Studio must not send audio message yet'
  );
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('SMART AUDIO EDITOR'));

  // Step 4: Edit audio volume + crop circular, then preview
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-EDIT-1', 'audioedit volume 150')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('150%'));
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-CROP-1', 'crop circular')]);

  const beforePreviewCount = sentMessages.length;
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-PREV-1', 'preview')]);
  const previewMsgs = sentMessages.slice(beforePreviewCount);
  assert.ok(previewMsgs.some((m) => Boolean(m.content.sticker)), 'Preview should send WebP preview sticker');
  assert.ok(previewMsgs.some((m) => Boolean(m.content.audio)), 'Preview should send OGG/Opus preview audio');
  assert.ok(previewMsgs.some((m) => String(m.content.text || '').includes('STUDIO PREVIEW')));

  // Step 5-6: Confirm '1' -> relays ONE Native Field-134 + Field-26 Sound Sticker
  const beforeRelay = relayedMessages.length;
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'ST-GO-1', '1')]);
  assert.equal(relayedMessages.length - beforeRelay, 1);
  const parts = extractSoundStickerParts(relayedMessages[relayedMessages.length - 1].message);
  assert.equal(parts.isNativeSoundSticker, true);
  assert.equal(parts.audioMessage?.mimetype, 'audio/ogg; codecs=opus');
});

test('v1.2.8 Video 5-Mode Menu supports Choice 4 (Loop Audio Asli) & Choice 5 (Mix Audio)', async () => {
  const userJid = '628771280002@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket();

  // Choice 4: Loop short original audio cleanly to Native Sound Sticker
  await handleIncomingMessages(sock, [makeMediaMsg(userJid, 'V5-VID-1', 'videoMessage', videoWithShortAudioBuf)]);
  const promptText = String(sentMessages[sentMessages.length - 1].content.text);
  assert.ok(promptText.includes('Sound Sticker + Loop Audio Asli'));
  assert.ok(promptText.includes('Sound Sticker + Mix Audio'));

  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'V5-CH-4', '4')]);
  assert.equal(relayedMessages.length, 1);
  const parts4 = extractSoundStickerParts(relayedMessages[0].message);
  assert.equal(parts4.isNativeSoundSticker, true);

  // Choice 5: Mix original video audio + uploaded audio
  await handleIncomingMessages(sock, [makeMediaMsg(userJid, 'V5-VID-2', 'videoMessage', video3sWithAudioBuf)]);
  await handleIncomingMessages(sock, [makeTextMsg(userJid, 'V5-CH-5', '5')]);
  await handleIncomingMessages(sock, [makeMediaMsg(userJid, 'V5-AUD-2', 'audioMessage', audio1sBuf)]);
  assert.equal(relayedMessages.length, 2);
  const parts5 = extractSoundStickerParts(relayedMessages[1].message);
  assert.equal(parts5.isNativeSoundSticker, true);
});

test('v1.2.8 Batch Mode queues multiple images and renders on selesai; Sound Favorites isolate per user', async () => {
  const userA = '628771280003@s.whatsapp.net';
  const userB = '628771280004@s.whatsapp.net';
  const { sock, sentMessages } = createMockSocket();

  // Batch flow
  await handleIncomingMessages(sock, [makeTextMsg(userA, 'BAT-START', 'batch')]);
  await handleIncomingMessages(sock, [makeMediaMsg(userA, 'BAT-IMG-1', 'imageMessage', pngSquareBuf)]);
  await handleIncomingMessages(sock, [makeMediaMsg(userA, 'BAT-IMG-2', 'imageMessage', pngLandscapeBuf)]);
  const beforeExec = sentMessages.length;
  await handleIncomingMessages(sock, [makeTextMsg(userA, 'BAT-DONE', 'selesai')]);
  const batchOutputs = sentMessages.slice(beforeExec);
  const stickersSent = batchOutputs.filter((m) => Boolean(m.content.sticker));
  assert.equal(stickersSent.length, 2);

  // Favorites per-user CRUD + isolation + Studio reuse via 'fav 1'
  const { user: recA } = upsertUserInteraction({ jid: userA, incrementUsage: false });
  const { user: recB } = upsertUserInteraction({ jid: userB, incrementUsage: false });
  const savedA = saveSoundFavorite({
    userId: recA.id,
    name: 'KetawaLucu',
    opusBuffer: audio1sBuf,
    durationSeconds: 1.0,
  });
  assert.equal(savedA.ok, true);
  assert.equal(listSoundFavorites(recA.id).length, 1);
  assert.equal(listSoundFavorites(recB.id).length, 0);

  await handleIncomingMessages(sock, [makeTextMsg(userA, 'FAV-LIST', 'soundlist')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('KetawaLucu'));

  assert.ok(deleteSoundFavorite(recA.id, 'KetawaLucu'));
  assert.equal(listSoundFavorites(recA.id).length, 0);
});

test('v1.2.8 Providers include Reddit & Generic (9 total), Admin commands & Studio Monitor API work', async () => {
  // Check 9 providers including reddit & generic
  assert.equal(providerRegistry.listProviderStatuses().length, 9);
  assert.equal(providerRegistry.detectProviderForUrl('https://www.reddit.com/r/funny/comments/abc/clip/')?.id, 'reddit');
  assert.equal(providerRegistry.detectProviderForUrl('https://media.example.org/watch/123')?.id, 'generic');

  // Admin studio commands from Owner
  const ownerJid = '628111111111@s.whatsapp.net';
  const { sock, sentMessages } = createMockSocket();
  await handleIncomingMessages(sock, [makeTextMsg(ownerJid, 'ADM-ST-INFO', '!studioinfo')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('STUDIO MONITOR SUMMARY'));

  await handleIncomingMessages(sock, [makeTextMsg(ownerJid, 'ADM-STOR', '!storageinfo')]);
  assert.ok(String(sentMessages[sentMessages.length - 1].content.text).includes('STORAGE & PERSISTENCE INFO'));

  await handleIncomingMessages(sock, [makeTextMsg(ownerJid, 'ADM-PROV', '!toggleprovider reddit off')]);
  assert.equal(providerRegistry.getProviderStatus('reddit')?.enabled, false);
  await handleIncomingMessages(sock, [makeTextMsg(ownerJid, 'ADM-PROV-ON', '!toggleprovider reddit on')]);
  assert.equal(providerRegistry.getProviderStatus('reddit')?.enabled, true);

  // Express REST API: GET /api/studio/monitor & POST /api/studio/toggle
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    const setupRes = await fetch(`${baseUrl}/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(setupRes.status, 200);
    const { token } = (await setupRes.json()) as { token: string };
    const authHeader = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const monRes = await fetch(`${baseUrl}/studio/monitor`, { headers: authHeader });
    assert.equal(monRes.status, 200);
    const monJson = (await monRes.json()) as {
      appVersion: string;
      studioEnabled: boolean;
      providers: unknown[];
      storage: { dataDir: string };
    };
    assert.equal(monJson.appVersion, '1.2.8');
    assert.equal(monJson.studioEnabled, true);
    assert.equal(monJson.providers.length, 9);
    assert.ok(monJson.storage.dataDir);

    const toggleRes = await fetch(`${baseUrl}/studio/toggle`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleJson = (await toggleRes.json()) as { studioEnabled: boolean };
    assert.equal(toggleJson.studioEnabled, false);
    assert.equal(getBotConfig().studioEnabled, false);

    // Re-enable studio cleanly
    await fetch(`${baseUrl}/studio/toggle`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(getBotConfig().studioEnabled, true);
  } finally {
    server.close();
  }
});
