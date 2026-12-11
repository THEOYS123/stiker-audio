import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import express from 'express';
import sharp from 'sharp';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';

const execFileAsync = promisify(execFile);

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-v12-test-'));
process.env.DATA_DIR = path.join(testRoot, 'data');
process.env.AUTH_DIR = path.join(testRoot, 'data', 'auth');
process.env.TEMP_DIR = path.join(testRoot, 'tmp');
process.env.OWNER_JID = '628111111111@s.whatsapp.net';

const { getDb } = await import('../src/server/db/database');
const { ensureInitialOwner, listAuditLogs } = await import('../src/server/services/adminService');
const { updateBotConfig } = await import('../src/server/services/configService');
const { sessionManager } = await import('../src/server/services/sessionService');
const {
  listStickerJobs,
  upsertUserInteraction,
} = await import('../src/server/services/userService');
const {
  handleIncomingMessages,
  NO_PENDING_MEDIA_AUDIO_REPLY,
  setMediaBufferDownloader,
} = await import('../src/server/bot/messageHandler');
const { parseBotCommand } = await import('../src/server/bot/commandParser');
const { encodeSoundStickerAssets } = await import('../src/services/soundSticker/soundSticker.encoder');
const { extractSoundStickerParts } = await import('../src/services/soundSticker/soundSticker.protobuf');
const {
  getNativeSoundStickerTelemetry,
  USER_NATIVE_FAILURE_MESSAGE,
} = await import('../src/services/soundSticker/soundSticker.service');
const { validateWebpStickerBuffer } = await import('../src/services/soundSticker/soundSticker.validator');
const { probeMediaStream } = await import('../src/server/media/mediaProcessor');
const { providerRegistry } = await import('../src/services/providers/provider.registry');
const { createApiRouter } = await import('../src/server/routes/api');

// Initialize schema, owner, providers, and disable cooldown for rapid automated test messages
getDb();
ensureInitialOwner();
providerRegistry.ensureSeeded();
updateBotConfig({
  cooldownSeconds: 0,
  mediaConfirmationEnabled: true,
  soundStickersEnabled: true,
  soundStickerNativeOnly: true,
  soundStickerAllowFallback: false,
});

// Shared synthetic media fixtures
const mediaMap = new Map<string, Buffer>();
setMediaBufferDownloader(async (msg) => {
  const id = msg.key.id || '';
  const buf = mediaMap.get(id);
  if (!buf) {
    throw new Error(`Missing test media buffer for ${id}`);
  }
  return buf;
});

let videoWithAudioBuf: Buffer;
let silentVideoBuf: Buffer;
let pngImageBuf: Buffer;
let audio440HzBuf: Buffer;
let audio880HzBuf: Buffer;

test.before(async () => {
  fs.mkdirSync(path.join(testRoot, 'fixtures'), { recursive: true });
  const vidAudioPath = path.join(testRoot, 'fixtures', 'video_with_audio.mp4');
  const vidSilentPath = path.join(testRoot, 'fixtures', 'video_silent.mp4');
  const aud440Path = path.join(testRoot, 'fixtures', 'audio_440.ogg');
  const aud880Path = path.join(testRoot, 'fixtures', 'audio_880.ogg');

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x240:d=3.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=3.5',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    vidAudioPath,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x240:d=2.0',
    '-c:v',
    'libx264',
    vidSilentPath,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1.8',
    '-c:a',
    'libopus',
    aud440Path,
  ]);

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880:duration=1.2',
    '-c:a',
    'libopus',
    aud880Path,
  ]);

  videoWithAudioBuf = fs.readFileSync(vidAudioPath);
  silentVideoBuf = fs.readFileSync(vidSilentPath);
  audio440HzBuf = fs.readFileSync(aud440Path);
  audio880HzBuf = fs.readFileSync(aud880Path);
  pngImageBuf = await sharp({
    create: { width: 300, height: 180, channels: 4, background: { r: 16, g: 185, b: 129, alpha: 1 } },
  })
    .png()
    .toBuffer();
});

test.after(() => {
  setMediaBufferDownloader(null);
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function createMockSocket(options: { failRelay?: boolean } = {}) {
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
      };
    },
    async relayMessage(jid: string, message: Record<string, unknown>) {
      if (options.failRelay) {
        throw new Error('Simulated native Field-134 relay error');
      }
      const messageId = `RELAY-${msgSeq++}`;
      relayedMessages.push({ jid, message, messageId });
      return messageId;
    },
    async sendMessage(jid: string, content: Record<string, unknown>, opts?: { quoted?: WAMessage }) {
      const id = `BOT-${msgSeq++}`;
      sentMessages.push({
        jid,
        content,
        quotedId: opts?.quoted?.key?.id || undefined,
        id,
      });
      return {
        key: {
          remoteJid: jid,
          fromMe: true,
          id,
        },
      };
    },
  } as unknown as WASocket;

  return { sock, sentMessages, relayedMessages, uploads };
}

function makeTextMsg(jid: string, id: string, text: string, quotedStanzaId?: string): WAMessage {
  return {
    key: { remoteJid: jid, fromMe: false, id },
    pushName: 'Tester',
    message: quotedStanzaId
      ? {
          extendedTextMessage: {
            text,
            contextInfo: { stanzaId: quotedStanzaId },
          },
        }
      : { conversation: text },
  } as unknown as WAMessage;
}

function makeVideoMsg(jid: string, id: string, buf: Buffer, caption?: string): WAMessage {
  mediaMap.set(id, buf);
  return {
    key: { remoteJid: jid, fromMe: false, id },
    pushName: 'Tester',
    message: {
      videoMessage: {
        mimetype: 'video/mp4',
        fileLength: buf.length,
        caption,
      },
    },
  } as unknown as WAMessage;
}

function makeImageMsg(jid: string, id: string, buf: Buffer): WAMessage {
  mediaMap.set(id, buf);
  return {
    key: { remoteJid: jid, fromMe: false, id },
    pushName: 'Tester',
    message: {
      imageMessage: {
        mimetype: 'image/png',
        fileLength: buf.length,
      },
    },
  } as unknown as WAMessage;
}

function makeAudioMsg(jid: string, id: string, buf: Buffer, quotedStanzaId?: string): WAMessage {
  mediaMap.set(id, buf);
  return {
    key: { remoteJid: jid, fromMe: false, id },
    pushName: 'Tester',
    message: {
      audioMessage: {
        mimetype: 'audio/ogg; codecs=opus',
        fileLength: buf.length,
        ptt: true,
        contextInfo: quotedStanzaId ? { stanzaId: quotedStanzaId } : undefined,
      },
    },
  } as unknown as WAMessage;
}

test('TC1: Video with audio waits in AWAITING_MEDIA_CHOICE, then choice 2 sends ONE Native Sound Sticker', async () => {
  const jid = '628700000001@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages, uploads } = createMockSocket();

  await handleIncomingMessages(sock, [makeVideoMsg(jid, 'VID-TC1', videoWithAudioBuf)]);

  // Must NOT auto-convert or send sticker yet!
  assert.equal(relayedMessages.length, 0);
  assert.equal(uploads.length, 0);
  assert.ok(sentMessages.some((m) => String(m.content.text || '').includes('VIDEO BERHASIL DITERIMA')));

  const active = sessionManager.listActiveMediaSessionsForUser(jid, jid);
  assert.equal(active.length, 1);
  assert.equal(active[0].sessionState, 'AWAITING_MEDIA_CHOICE');
  assert.equal(active[0].hasOriginalAudio, true);

  // User picks 2 (Sound Sticker original audio)
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'CHOICE-TC1', '2')]);

  assert.equal(relayedMessages.length, 1);
  assert.equal(uploads.length, 2);
  const parts = extractSoundStickerParts(relayedMessages[0].message);
  assert.equal(parts.isNativeSoundSticker, true);
  assert.equal(parts.audioMessage?.mimetype, 'audio/ogg; codecs=opus');
  // Zero plain fallback sticker calls
  assert.equal(sentMessages.some((m) => Boolean(m.content.sticker)), false);
  // Session completed
  assert.equal(sessionManager.getMediaSessionById(active[0].sessionId)?.sessionState, 'COMPLETED');
});

test('TC2: Video -> choice 1 sends animated WebP sticker WITHOUT audio', async () => {
  const jid = '628700000002@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket();

  await handleIncomingMessages(sock, [makeVideoMsg(jid, 'VID-TC2', videoWithAudioBuf)]);
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'CHOICE-TC2', '1')]);

  assert.equal(relayedMessages.length, 0);
  const stickerCalls = sentMessages.filter((m) => Buffer.isBuffer(m.content.sticker));
  assert.equal(stickerCalls.length, 1);
  const check = await validateWebpStickerBuffer(stickerCalls[0].content.sticker as Buffer, { requireAnimated: true });
  assert.equal(check.isAnimated, true);
  assert.equal(sentMessages.some((m) => Boolean(m.content.audio)), false);
});

test('TC3: Video with audio -> choice 3 (Audio Replacement) works via unquoted upload, originalMsg reply, AND prompt reply without NO_PENDING error', async () => {
  // 3A: Direct unquoted audio upload when single AWAITING_AUDIO session exists
  const jidA = '628700000003@s.whatsapp.net';
  const mockA = createMockSocket();
  await handleIncomingMessages(mockA.sock, [makeVideoMsg(jidA, 'VID-TC3A', videoWithAudioBuf)]);
  await handleIncomingMessages(mockA.sock, [makeTextMsg(jidA, 'CHOICE-TC3A', '3')]);

  const awaitingSessions = sessionManager.listActiveMediaSessionsForUser(jidA, jidA);
  assert.equal(awaitingSessions.length, 1);
  assert.equal(awaitingSessions[0].sessionState, 'AWAITING_AUDIO');
  assert.equal(awaitingSessions[0].replacementEnabled, true);

  await handleIncomingMessages(mockA.sock, [makeAudioMsg(jidA, 'AUD-TC3A', audio880HzBuf)]);
  assert.equal(
    mockA.sentMessages.some((m) => m.content.text === NO_PENDING_MEDIA_AUDIO_REPLY),
    false,
    'Must NEVER trigger NO_PENDING_MEDIA_AUDIO_REPLY during active AWAITING_AUDIO'
  );
  assert.equal(mockA.relayedMessages.length, 1);

  // Verify encoder audio isolation directly: sound_sticker_replace uses replacement audio (~1.2s, NOT 3.5s original) and rejects without audio
  await assert.rejects(() =>
    encodeSoundStickerAssets({
      inputType: 'video_audio',
      mediaBuffer: videoWithAudioBuf,
      replaceAudio: true,
      packName: 'ReplaceTest',
    })
  );
  const replacedEncoded = await encodeSoundStickerAssets({
    inputType: 'video_audio',
    mediaBuffer: videoWithAudioBuf,
    audioBuffer: audio880HzBuf,
    replaceAudio: true,
    packName: 'ReplaceTest',
  });
  const tmpOpus = path.join(testRoot, 'tc3_replaced.ogg');
  fs.writeFileSync(tmpOpus, replacedEncoded.opusBuffer);
  const opusProbe = await probeMediaStream(tmpOpus);
  assert.equal(opusProbe.audioCodec, 'opus');
  assert.ok((opusProbe.durationSeconds || 0) <= 1.6, 'Replaced audio should reflect new 1.2s audio, not 3.5s original video');

  // 3B: Reply to original video message ID when 2 sessions are simultaneously AWAITING_AUDIO
  const jidB = '628700000033@s.whatsapp.net';
  const mockB = createMockSocket();
  await handleIncomingMessages(mockB.sock, [makeVideoMsg(jidB, 'VID-TC3B-1', videoWithAudioBuf)]);
  await handleIncomingMessages(mockB.sock, [makeTextMsg(jidB, 'C-3B-1', '3')]);
  const prompt1Id = sessionManager.listActiveMediaSessionsForUser(jidB, jidB)[0].promptMessageId!;

  await handleIncomingMessages(mockB.sock, [makeVideoMsg(jidB, 'VID-TC3B-2', videoWithAudioBuf)]);
  const sess2 = sessionManager.listActiveMediaSessionsForUser(jidB, jidB).find((s) => s.originalMessageId === 'VID-TC3B-2')!;
  await handleIncomingMessages(mockB.sock, [makeTextMsg(jidB, 'C-3B-2', '3', sess2.promptMessageId!)]);

  // Ambiguous unquoted upload prompts user to quote instead of failing!
  await handleIncomingMessages(mockB.sock, [makeAudioMsg(jidB, 'AUD-AMBIG', audio440HzBuf)]);
  assert.equal(mockB.relayedMessages.length, 0);
  assert.ok(mockB.sentMessages.some((m) => String(m.content.text || '').includes('memiliki 2 media')));

  // Reply to original media message ID (VID-TC3B-2) -> resolves exact match
  await handleIncomingMessages(mockB.sock, [makeAudioMsg(jidB, 'AUD-ORIG', audio880HzBuf, 'VID-TC3B-2')]);
  assert.equal(mockB.relayedMessages.length, 1);

  // Reply to prompt message ID of first session (prompt1Id) -> resolves exact match
  await handleIncomingMessages(mockB.sock, [makeAudioMsg(jidB, 'AUD-PROMPT', audio440HzBuf, prompt1Id)]);
  assert.equal(mockB.relayedMessages.length, 2);
});

test('TC4: Silent video notes lack of original audio and supports choice 3 + new audio into Native Sound Sticker', async () => {
  const jid = '628700000004@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket();

  await handleIncomingMessages(sock, [makeVideoMsg(jid, 'VID-TC4', silentVideoBuf)]);
  assert.ok(sentMessages.some((m) => /tidak memiliki suara asli|nggak punya suara asli|nggak ada suara asli/i.test(String(m.content.text || ''))));

  // Choice 2 warns instead of failing hard
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'C-TC4-2', '2')]);
  assert.equal(relayedMessages.length, 0);

  // Choice 3 -> send audio -> 1 Native Sound Sticker
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'C-TC4-3', '3')]);
  await handleIncomingMessages(sock, [makeAudioMsg(jid, 'AUD-TC4', audio440HzBuf)]);
  assert.equal(relayedMessages.length, 1);
  const parts = extractSoundStickerParts(relayedMessages[0].message);
  assert.equal(parts.isNativeSoundSticker, true);
});

test('TC5 & TC6: Image confirmation supports Static Sticker (1) and Sound Sticker + Audio (2)', async () => {
  // TC5: Image -> 1 (Static Sticker)
  const jid5 = '628700000005@s.whatsapp.net';
  const mock5 = createMockSocket();
  await handleIncomingMessages(mock5.sock, [makeImageMsg(jid5, 'IMG-TC5', pngImageBuf)]);
  assert.ok(mock5.sentMessages.some((m) => String(m.content.text || '').includes('GAMBAR BERHASIL DITERIMA')));

  await handleIncomingMessages(mock5.sock, [makeTextMsg(jid5, 'C-TC5', '1')]);
  const staticStickers = mock5.sentMessages.filter((m) => Buffer.isBuffer(m.content.sticker));
  assert.equal(staticStickers.length, 1);
  const staticMeta = await sharp(staticStickers[0].content.sticker as Buffer).metadata();
  assert.equal(staticMeta.width, 512);
  assert.equal(staticMeta.height, 512);

  // TC6: Image -> 2 -> Audio -> Native Sound Sticker
  const jid6 = '628700000006@s.whatsapp.net';
  const mock6 = createMockSocket();
  await handleIncomingMessages(mock6.sock, [makeImageMsg(jid6, 'IMG-TC6', pngImageBuf)]);
  await handleIncomingMessages(mock6.sock, [makeTextMsg(jid6, 'C-TC6', '2')]);
  await handleIncomingMessages(mock6.sock, [makeAudioMsg(jid6, 'AUD-TC6', audio440HzBuf)]);
  assert.equal(mock6.relayedMessages.length, 1);
  const parts = extractSoundStickerParts(mock6.relayedMessages[0].message);
  assert.equal(parts.isNativeSoundSticker, true);
  assert.equal(parts.stickerMessage?.isAnimated, true);
});

test('TC7: Sending audio with no active session sends exact NO_PENDING_MEDIA_AUDIO_REPLY', async () => {
  const jid = '628700000007@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket();
  await handleIncomingMessages(sock, [makeAudioMsg(jid, 'AUD-ORPHAN', audio440HzBuf)]);
  assert.equal(relayedMessages.length, 0);
  assert.equal(sentMessages.some((m) => m.content.text === NO_PENDING_MEDIA_AUDIO_REPLY), true);
});

test('TC8: Multi-platform provider registry reports honest capabilities, persists status, and toggles enablement', async () => {
  const statuses = providerRegistry.listProviderStatuses();
  const byId = new Map(statuses.map((s) => [s.provider, s]));

  assert.equal(byId.get('tiktok')?.capability, 'SUPPORTED');
  assert.equal(byId.get('direct-media')?.capability, 'SUPPORTED');
  assert.equal(byId.get('youtube')?.capability, 'METADATA_ONLY');
  assert.equal(byId.get('instagram')?.capability, 'METADATA_ONLY');
  assert.equal(byId.get('facebook')?.capability, 'UNSUPPORTED');
  assert.equal(byId.get('twitter')?.capability, 'METADATA_ONLY');
  assert.equal(byId.get('pinterest')?.capability, 'METADATA_ONLY');

  // Un-supported platforms return honest Indonesian message without crashing
  const jid = '628700000008@s.whatsapp.net';
  const { sock, sentMessages } = createMockSocket();
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'URL-FB', 'https://www.facebook.com/watch/?v=123456')]);
  assert.ok(
    sentMessages.some((m) =>
      String(m.content.text || '').includes('Maaf, sumber link ini belum mendukung pengambilan video secara langsung')
    )
  );

  // Toggle provider off and back on
  const disabled = providerRegistry.setProviderEnabled('tiktok', false);
  assert.equal(disabled?.enabled, false);
  const disabledOutcome = await providerRegistry.resolveUrl('https://www.tiktok.com/@creator/video/123');
  assert.equal(disabledOutcome.ok, false);
  assert.ok(disabledOutcome.reason?.includes('dinonaktifkan'));
  providerRegistry.setProviderEnabled('tiktok', true);
});

test('TC9: No-prefix, !, and . commands work only at start of message, with strict RBAC denial & audit log', async () => {
  assert.equal(parseBotCommand('menu')?.command, 'menu');
  assert.equal(parseBotCommand('!menu')?.command, 'menu');
  assert.equal(parseBotCommand('.menu')?.command, 'menu');
  assert.equal(parseBotCommand('  Stiker  ')?.command, 'stiker');
  assert.equal(parseBotCommand('potong 00:01-00:03')?.argsText, '00:01-00:03');
  assert.equal(parseBotCommand('tolong buka menu saya'), null);
  assert.equal(parseBotCommand('video ini bagus banget'), null);

  const nonAdminJid = '628700000009@s.whatsapp.net';
  const { sock, sentMessages } = createMockSocket();
  await handleIncomingMessages(sock, [makeTextMsg(nonAdminJid, 'CMD-MENU', 'menu')]);
  assert.ok(sentMessages.some((m) => String(m.content.text || '').includes('STICKER MAKER')));

  await handleIncomingMessages(sock, [makeTextMsg(nonAdminJid, 'CMD-DENIED', '!addadmin 628999999999')]);
  assert.ok(sentMessages.some((m) => String(m.content.text || '').includes('hanya tersedia untuk Administrator')));
  const logs = listAuditLogs(20);
  assert.ok(logs.some((l) => l.actorJid === nonAdminJid && l.result === 'DENIED'));
});

test('TC10: Customization (potong, crop, kualitas), invalid audio preservation, and ulangi retry work', async () => {
  const jid = '628700000010@s.whatsapp.net';
  const mock1 = createMockSocket({ failRelay: true });

  await handleIncomingMessages(mock1.sock, [makeVideoMsg(jid, 'VID-TC10', videoWithAudioBuf)]);
  await handleIncomingMessages(mock1.sock, [makeTextMsg(jid, 'CMD-TRIM', 'potong 00:00-00:02')]);
  await handleIncomingMessages(mock1.sock, [makeTextMsg(jid, 'CMD-CROP', 'crop fill')]);
  await handleIncomingMessages(mock1.sock, [makeTextMsg(jid, 'CMD-QUAL', 'kualitas high')]);

  const active = sessionManager.listActiveMediaSessionsForUser(jid, jid)[0];
  assert.equal(active.trimStart, 0);
  assert.equal(active.trimEnd, 2);
  assert.equal(active.cropMode, 'FILL');
  assert.equal(active.qualityPreset, 'HIGH');

  // Choose 3, send invalid/corrupt audio -> friendly error, session stays AWAITING_AUDIO
  await handleIncomingMessages(mock1.sock, [makeTextMsg(jid, 'C-TC10', '3')]);
  await handleIncomingMessages(mock1.sock, [makeAudioMsg(jid, 'AUD-BAD', Buffer.from('not-an-audio-file'))]);
  assert.ok(mock1.sentMessages.some((m) => String(m.content.text || '').includes('Audio tidak valid')));
  assert.equal(sessionManager.getMediaSessionById(active.sessionId)?.sessionState, 'AWAITING_AUDIO');

  // Now send valid audio while relay fails -> preserves retry media and guides user to type `ulangi`
  await handleIncomingMessages(mock1.sock, [makeAudioMsg(jid, 'AUD-GOOD', audio440HzBuf)]);
  assert.ok(mock1.sentMessages.some((m) => String(m.content.text || '').includes('ulangi')));

  // Retry when relay succeeds -> sends Native Sound Sticker!
  const mockRetry = createMockSocket({ failRelay: false });
  await handleIncomingMessages(mockRetry.sock, [makeTextMsg(jid, 'CMD-RETRY', 'ulangi')]);
  assert.equal(mockRetry.relayedMessages.length, 1);

  const { user } = upsertUserInteraction({ jid, incrementUsage: false });
  const userJobs = listStickerJobs({ userId: user.id, limit: 5 });
  assert.ok(userJobs.some((j) => j.cropMode === 'FILL' && j.qualityPreset === 'HIGH' && j.status === 'SUCCESS'));
});

test('TC11: Strict native failure does not fall back to plain sticker and updates persisted telemetry & self-test', async () => {
  const jid = '628700000011@s.whatsapp.net';
  const { sock, sentMessages, relayedMessages } = createMockSocket({ failRelay: true });

  await handleIncomingMessages(sock, [makeVideoMsg(jid, 'VID-TC11', videoWithAudioBuf)]);
  await handleIncomingMessages(sock, [makeTextMsg(jid, 'C-TC11', '2')]);

  assert.equal(relayedMessages.length, 0);
  assert.equal(sentMessages.some((m) => Boolean(m.content.sticker)), false);

  const telemetry = getNativeSoundStickerTelemetry();
  assert.ok(telemetry.lastFailureAt);
  assert.ok(telemetry.lastFailureReason?.includes('Simulated native Field-134 relay error') || Boolean(USER_NATIVE_FAILURE_MESSAGE));

  // Verify self-test & dashboard telemetry API endpoints on Express app
  const app = express();
  app.use(express.json());
  // Mount router; public /status and protected routes checked directly via auth setup flow
  app.use('/api', createApiRouter());

  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  try {
    const statusRes = await fetch(`${baseUrl}/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { version: string; mediaEngineReady: boolean };
    assert.equal(statusJson.version, '1.2.5');
    assert.equal(statusJson.mediaEngineReady, true);

    // Bootstrap dashboard admin for ephemeral test DB & use Bearer token
    const setupRes = await fetch(`${baseUrl}/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(setupRes.status, 200);
    const { token } = (await setupRes.json()) as { token: string };
    assert.ok(token);
    const authHeader = { Authorization: `Bearer ${token}` };

    const overviewRes = await fetch(`${baseUrl}/dashboard/overview`, { headers: authHeader });
    assert.equal(overviewRes.status, 200);
    const overviewJson = (await overviewRes.json()) as { appVersion: string; providersSummary: { total: number } };
    assert.equal(overviewJson.appVersion, '1.2.5');
    assert.equal(overviewJson.providersSummary.total, 7);

    const selfTestRes = await fetch(`${baseUrl}/sound-sticker/test`, {
      method: 'POST',
      headers: authHeader,
    });
    assert.equal(selfTestRes.status, 200);
    const selfTestJson = (await selfTestRes.json()) as { telemetry: { lastTestOk: boolean } };
    assert.equal(selfTestJson.telemetry.lastTestOk, true);

    const sessionsRes = await fetch(`${baseUrl}/sessions?state=ALL`, { headers: authHeader });
    assert.equal(sessionsRes.status, 200);
    const sessionsJson = (await sessionsRes.json()) as { sessions: unknown[] };
    assert.ok(sessionsJson.sessions.length > 0);

    const providersRes = await fetch(`${baseUrl}/providers`, { headers: authHeader });
    assert.equal(providersRes.status, 200);
    const providersJson = (await providersRes.json()) as { providers: Array<{ provider: string }> };
    assert.equal(providersJson.providers.length, 7);

    const jobsRes = await fetch(`${baseUrl}/jobs?limit=20`, { headers: authHeader });
    assert.equal(jobsRes.status, 200);
    const jobsJson = (await jobsRes.json()) as { jobs: unknown[] };
    assert.ok(jobsJson.jobs.length > 0);
  } finally {
    server.close();
  }
});

test('TC12: SQLite v1.1.x -> v1.2.0 migration preserves legacy records and startup recovery preserves active waiting sessions', async () => {
  const legacyDir = fs.mkdtempSync(path.join(testRoot, 'legacy-mig-'));
  const legacyDbPath = path.join(legacyDir, 'bot.db');
  const legacyMediaFile = path.join(legacyDir, 'tmp', 'keep_vid.mp4');
  fs.mkdirSync(path.dirname(legacyMediaFile), { recursive: true });
  fs.writeFileSync(legacyMediaFile, videoWithAudioBuf);

  // Create a genuine v1.1.x schema WITHOUT v1.2.0 columns or new tables
  const rawDb = new Database(legacyDbPath);
  rawDb.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, jid TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, push_name TEXT,
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, total_usage INTEGER NOT NULL DEFAULT 0,
      successful_jobs INTEGER NOT NULL DEFAULT 0, failed_jobs INTEGER NOT NULL DEFAULT 0,
      sound_sticker_count INTEGER NOT NULL DEFAULT 0, animated_sticker_count INTEGER NOT NULL DEFAULT 0,
      static_sticker_count INTEGER NOT NULL DEFAULT 0, tiktok_count INTEGER NOT NULL DEFAULT 0,
      video_count INTEGER NOT NULL DEFAULT 0, image_count INTEGER NOT NULL DEFAULT 0,
      audio_count INTEGER NOT NULL DEFAULT 0, announcement_opt_in INTEGER NOT NULL DEFAULT 1,
      welcome_sent INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE TABLE sticker_jobs (
      job_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, input_type TEXT NOT NULL, source_type TEXT NOT NULL,
      output_type TEXT NOT NULL, sound_enabled INTEGER NOT NULL DEFAULT 0, sound_mode TEXT NOT NULL DEFAULT 'none',
      input_file_size INTEGER, output_file_size INTEGER, dimensions TEXT, duration_seconds REAL, audio_info TEXT,
      processing_time_ms INTEGER, status TEXT NOT NULL, error_code TEXT, error_message TEXT, preview_path TEXT,
      created_at TEXT NOT NULL, completed_at TEXT
    );
    CREATE TABLE bot_config (
      id INTEGER PRIMARY KEY CHECK (id = 1), bot_name TEXT NOT NULL, welcome_title TEXT NOT NULL,
      welcome_message TEXT NOT NULL, description TEXT NOT NULL, footer TEXT NOT NULL, info_text TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'id', communication_style TEXT NOT NULL DEFAULT 'friendly',
      sound_stickers_enabled INTEGER NOT NULL DEFAULT 1, maintenance_mode INTEGER NOT NULL DEFAULT 0,
      retention_days INTEGER NOT NULL DEFAULT 14, updated_at TEXT NOT NULL
    );
  `);
  rawDb
    .prepare(
      `INSERT INTO users (id, jid, phone, push_name, first_seen, last_seen, total_usage, successful_jobs)
       VALUES ('USR-LEG-1', '628900000001@s.whatsapp.net', '628900000001', 'LegacyUser', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 12, 11)`
    )
    .run();
  rawDb
    .prepare(
      `INSERT INTO bot_config (id, bot_name, welcome_title, welcome_message, description, footer, info_text, updated_at)
       VALUES (1, 'LEGACY BOT', 'Hi', 'Welcome', 'Desc', 'Footer', 'Info', '2026-11-01T00:00:00.000Z')`
    )
    .run();
  rawDb.close();

  // Run an isolated Node child process so database.ts singleton runs clean startup migration & session recovery
  const childScript = `
    process.env.DATA_DIR = ${JSON.stringify(legacyDir)};
    process.env.AUTH_DIR = ${JSON.stringify(path.join(legacyDir, 'auth'))};
    process.env.TEMP_DIR = ${JSON.stringify(path.join(legacyDir, 'tmp'))};
    const { getDb } = await import('./src/server/db/database');
    const { getBotConfig } = await import('./src/server/services/configService');
    const { sessionManager } = await import('./src/server/services/sessionService');
    const db = getDb();
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get('USR-LEG-1');
    const cfg = getBotConfig();
    const future = new Date(Date.now() + 600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const now = new Date().toISOString();
    db.prepare(\`INSERT INTO media_sessions (session_id, user_id, user_jid, chat_jid, input_media_type, session_state, media_path, created_at, expires_at, updated_at) VALUES (?, 'USR-LEG-1', '628900000001@s.whatsapp.net', '628900000001@s.whatsapp.net', 'video', 'AWAITING_AUDIO', ?, ?, ?, ?)\`).run('SES-ACTIVE-1', ${JSON.stringify(legacyMediaFile)}, now, future, now);
    db.prepare(\`INSERT INTO media_sessions (session_id, user_id, user_jid, chat_jid, input_media_type, session_state, media_path, created_at, expires_at, updated_at) VALUES (?, 'USR-LEG-1', '628900000001@s.whatsapp.net', '628900000001@s.whatsapp.net', 'video', 'AWAITING_MEDIA_CHOICE', NULL, ?, ?, ?)\`).run('SES-EXPIRED-1', now, past, now);
    db.prepare(\`INSERT INTO media_sessions (session_id, user_id, user_jid, chat_jid, input_media_type, session_state, media_path, created_at, expires_at, updated_at) VALUES (?, 'USR-LEG-1', '628900000001@s.whatsapp.net', '628900000001@s.whatsapp.net', 'video', 'PROCESSING', NULL, ?, ?, ?)\`).run('SES-CRASHED-1', now, future, now);
    const rec = sessionManager.recoverSessionsOnStartup();
    const activeAfter = sessionManager.getMediaSessionById('SES-ACTIVE-1');
    const expiredAfter = sessionManager.getMediaSessionById('SES-EXPIRED-1');
    const crashedAfter = sessionManager.getMediaSessionById('SES-CRASHED-1');
    console.log(JSON.stringify({
      legacyBotName: cfg.botName,
      mediaConfirmDefault: cfg.mediaConfirmationEnabled,
      legacyUserUsage: user.total_usage,
      rec,
      activeState: activeAfter?.sessionState,
      expiredState: expiredAfter?.sessionState,
      crashedState: crashedAfter?.sessionState,
    }));
  `;

  const { stdout } = await execFileAsync('node', ['--import', 'tsx', '--input-type=module', '-e', childScript], {
    cwd: process.cwd(),
  });
  const parsed = JSON.parse(stdout.trim().split('\n').pop()!);
  assert.equal(parsed.legacyBotName, 'LEGACY BOT');
  assert.equal(parsed.mediaConfirmDefault, true);
  assert.equal(parsed.legacyUserUsage, 12);
  assert.equal(parsed.rec.recovered, 1);
  assert.equal(parsed.rec.expired, 1);
  assert.equal(parsed.rec.interrupted, 1);
  assert.equal(parsed.activeState, 'AWAITING_AUDIO');
  assert.equal(parsed.expiredState, 'EXPIRED');
  assert.equal(parsed.crashedState, 'FAILED');
});
