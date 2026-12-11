import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import express from 'express';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';

const execFileAsync = promisify(execFile);

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-v125-test-'));
process.env.DATA_DIR = path.join(testRoot, 'data');
process.env.AUTH_DIR = path.join(testRoot, 'data', 'auth');
process.env.TEMP_DIR = path.join(testRoot, 'tmp');
process.env.OWNER_JID = '628111111111@s.whatsapp.net';

fs.mkdirSync(process.env.AUTH_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.AUTH_DIR, 'creds.json'), JSON.stringify({ me: { id: '628111111111@s.whatsapp.net' } }));

const { getDb } = await import('../src/server/db/database');
const {
  addAdmin,
  addAdminWithSocketResolution,
  checkAdminPermission,
  ensureInitialOwner,
  getAdminAccessDiagnostics,
  listAuditLogs,
  removeAdmin,
} = await import('../src/server/services/adminService');
const { getBotConfig, updateBotConfig } = await import('../src/server/services/configService');
const {
  createStickerJob,
  getUserByIdentifier,
  upsertUserInteraction,
} = await import('../src/server/services/userService');
const { countEligibleRecipients, createDraftBroadcast, listBroadcastRecipients } = await import(
  '../src/server/services/broadcastService'
);
const { handleIncomingMessages } = await import('../src/server/bot/messageHandler');
const { lookupMappingInDb } = await import('../src/server/bot/senderIdentity');
const {
  formatBotIdentityReply,
  formatSeriousErrorReply,
  formatVideoChoicePrompt,
  isBotIdentityQuestion,
} = await import('../src/server/bot/conversation');
const {
  checkLatestBaileysRelease,
  classifySemverUpdate,
} = await import('../src/services/update/update.checker');
const { evaluateUpdatePolicy } = await import('../src/services/update/update.validator');
const { executeSafeRollback } = await import('../src/services/update/update.rollback');
const {
  BUNDLED_MAINTAINER_WA_VERSION,
  detectProtocolMismatch,
  markWaVersionWorking,
  recordProtocolMismatchEvent,
  resolveCompatibleWaVersion,
} = await import('../src/services/update/compatibility.manager');
const {
  runUpdateCheck,
  setUpdateOwnerNotifier,
} = await import('../src/services/update/update.manager');
const {
  evaluateAndNotifyHealthAlerts,
  getSystemHealthSnapshot,
} = await import('../src/server/services/healthService');
const {
  checkDuplicateMediaHash,
  claimInboundMessageId,
  computeBufferHash,
  jobQueueService,
} = await import('../src/server/services/jobQueueService');
const { providerRegistry } = await import('../src/services/providers/provider.registry');
const { createApiRouter } = await import('../src/server/routes/api');

getDb();
ensureInitialOwner();
providerRegistry.ensureSeeded();
updateBotConfig({
  cooldownSeconds: 0,
  personality: 'casual_id',
  emojiLevel: 'low',
});

test.after(() => {
  setUpdateOwnerNotifier(null);
  jobQueueService.setMaxWorkersForTest(null);
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function createMockSocket(options: {
  lidToPn?: Record<string, string>;
  pnToLid?: Record<string, string>;
  onWhatsAppMap?: Record<string, { exists: boolean; jid: string; lid?: string }>;
} = {}) {
  const sentMessages: Array<{ jid: string; text: string }> = [];
  const storedMappings: Array<{ lid: string; pn: string }> = [];

  const sock = {
    user: { id: '628111111111@s.whatsapp.net' },
    signalRepository: {
      lidMapping: {
        async getPNForLID(lid: string) {
          return options.lidToPn?.[lid] ?? null;
        },
        async getLIDForPN(pn: string) {
          return options.pnToLid?.[pn] ?? null;
        },
        async storeLIDPNMappings(pairs: Array<{ lid: string; pn: string }>) {
          storedMappings.push(...pairs);
        },
      },
    },
    async onWhatsApp(...jids: string[]) {
      return jids.map((j) => options.onWhatsAppMap?.[j] || { exists: true, jid: j });
    },
    async sendMessage(jid: string, content: { text?: string }) {
      sentMessages.push({ jid, text: String(content.text || '') });
      return { key: { remoteJid: jid, fromMe: true, id: `OUT-${sentMessages.length}` } };
    },
  } as unknown as WASocket;

  return { sock, sentMessages, storedMappings };
}

function makeTextMsg(params: {
  remoteJid: string;
  id: string;
  text: string;
  participant?: string;
  participantAlt?: string;
  remoteJidAlt?: string;
  pushName?: string;
}): WAMessage {
  return {
    key: {
      remoteJid: params.remoteJid,
      remoteJidAlt: params.remoteJidAlt,
      participant: params.participant,
      participantAlt: params.participantAlt,
      fromMe: false,
      id: params.id,
    },
    pushName: params.pushName || 'Tester',
    message: { conversation: params.text },
  } as unknown as WAMessage;
}

test('T1-T7: Admin Authentication handles PN, @lid, participantAlt, lidMapping, DB cache, Owner protection, and !admincheck', async () => {
  const { sock, sentMessages } = createMockSocket({
    lidToPn: {
      '9988776655@lid': '6289900112233@s.whatsapp.net',
    },
    pnToLid: {
      '6289900112244@s.whatsapp.net': '4455667788@lid',
    },
    onWhatsAppMap: {
      '6289900112244@s.whatsapp.net': {
        exists: true,
        jid: '6289900112244@s.whatsapp.net',
        lid: '4455667788@lid',
      },
    },
  });

  // Add normal admin via PN
  const added = addAdmin({
    phoneOrJid: '6289900112233',
    actorJid: '628111111111@s.whatsapp.net',
    actorPhone: '628111111111',
  });
  assert.equal(added.ok, true);

  // Add second admin with live socket PN+LID resolution
  const added2 = await addAdminWithSocketResolution({
    phoneOrJid: '+62 899-0011-2244',
    actorJid: '628111111111@s.whatsapp.net',
    actorPhone: '628111111111',
    sock,
  });
  assert.equal(added2.ok, true);
  assert.equal(added2.admin?.lidJid, '4455667788@lid');

  // 1. Owner DM -> !admin works
  await handleIncomingMessages(sock, [
    makeTextMsg({ remoteJid: '628111111111@s.whatsapp.net', id: 'ADM-OWN-1', text: '!admin' }),
  ]);
  assert.ok(sentMessages.at(-1)?.text.includes('ADMIN MENU (OWNER)'));

  // 2. Added admin DM via !admin, .admin, and unprefixed admin
  for (const [idx, cmdText] of ['!admin', '.admin', 'admin'].entries()) {
    await handleIncomingMessages(sock, [
      makeTextMsg({ remoteJid: '6289900112233@s.whatsapp.net', id: `ADM-PN-${idx}`, text: cmdText }),
    ]);
    assert.ok(sentMessages.at(-1)?.text.includes('ADMIN MENU (ADMIN)'), `Failed for ${cmdText}`);
  }

  // 3. Added admin in group via @lid + participantAlt -> succeeds & caches DB mapping
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '120363000111222@g.us',
      participant: '9988776655@lid',
      participantAlt: '6289900112233@s.whatsapp.net',
      id: 'ADM-GRP-ALT',
      text: '!admin',
    }),
  ]);
  assert.ok(sentMessages.at(-1)?.text.includes('ADMIN MENU (ADMIN)'));
  assert.equal(lookupMappingInDb('9988776655@lid').pnJid, '6289900112233@s.whatsapp.net');

  // 4. Added admin via @lid WITHOUT participantAlt -> resolves via signalRepository.lidMapping / DB cache
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '4455667788@lid',
      id: 'ADM-LID-ONLY',
      text: '!admin',
    }),
  ]);
  assert.ok(sentMessages.at(-1)?.text.includes('ADMIN MENU (ADMIN)'));

  // 5. Non-owner admin denied on Owner-only !admincheck
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '4455667788@lid',
      id: 'ADM-CHK-DENY',
      text: '!admincheck',
    }),
  ]);
  assert.ok(sentMessages.at(-1)?.text.includes('OWNER'));

  // 6. Owner !admincheck succeeds and never leaks secrets
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '628111111111@s.whatsapp.net',
      id: 'ADM-CHK-OWN',
      text: '!admincheck',
    }),
  ]);
  const diagReply = sentMessages.at(-1)?.text || '';
  assert.ok(diagReply.includes('ADMIN ACCESS DIAGNOSTICS'));
  assert.ok(!/password|token|creds/i.test(diagReply));

  // 7. Non-admin denied + logged in audit_logs
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '628555000999@s.whatsapp.net',
      id: 'NON-ADM-1',
      text: '!admin',
    }),
  ]);
  assert.ok(sentMessages.at(-1)?.text.includes('hanya tersedia untuk Administrator'));
  assert.ok(listAuditLogs(20).some((l) => l.actorJid === '628555000999@s.whatsapp.net' && l.result === 'DENIED'));

  // 8. Removed admin immediately loses permission
  const removed = removeAdmin({
    phoneOrJid: '6289900112244',
    actorJid: '628111111111@s.whatsapp.net',
    actorPhone: '628111111111',
  });
  assert.equal(removed.ok, true);
  assert.equal(checkAdminPermission('4455667788@lid').allowed, false);
});

test('Baileys Update Checker, Policy Gate, Safe Rollback & WA Web 4-Tier Fallback Chain work cleanly', async () => {
  assert.equal(classifySemverUpdate('7.0.0', '7.0.2'), 'PATCH');
  assert.equal(classifySemverUpdate('7.0.0', '7.1.0'), 'MINOR');
  assert.equal(classifySemverUpdate('7.0.0', '8.0.0'), 'MAJOR');
  assert.equal(classifySemverUpdate('7.0.0', '7.0.0'), 'NONE');

  const cfg = getBotConfig();
  assert.equal(evaluateUpdatePolicy({ tier: 'PATCH', hasBreakingNotes: false, config: cfg }).decision, 'AUTO_ELIGIBLE');
  assert.equal(
    evaluateUpdatePolicy({ tier: 'MAJOR', hasBreakingNotes: false, config: cfg }).decision,
    'OWNER_APPROVAL_REQUIRED'
  );

  // Mock npm & GitHub returning MAJOR update -> triggers owner alert & keeps auth intact
  const ownerAlerts: string[] = [];
  setUpdateOwnerNotifier(async (msg) => {
    ownerAlerts.push(msg);
  });

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('registry.npmjs.org')) {
      return new Response(JSON.stringify({ 'dist-tags': { latest: '8.0.0' } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        tag_name: 'v8.0.0',
        html_url: 'https://github.com/WhiskeySockets/Baileys/releases/tag/v8.0.0',
        body: 'Major release with breaking change on auth keys',
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const checkOnly = await checkLatestBaileysRelease({ fetchFn: mockFetch });
  assert.equal(checkOnly.updateTier, 'MAJOR');
  assert.equal(checkOnly.hasBreakingNotes, true);

  const runRes = await runUpdateCheck({ fetchFn: mockFetch, actor: 'TEST' });
  assert.equal(runRes.policy.requiresOwnerApproval, true);
  assert.equal(ownerAlerts.length, 1);

  // WA Web 4-tier fallback chain
  const tier1 = await resolveCompatibleWaVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1030000001], isLatest: true }),
    fetchBaileys: async () => ({ version: [2, 3000, 1029000001], isLatest: true }),
  });
  assert.equal(tier1.source, 'fetchLatestWaWebVersion');
  assert.equal(tier1.fallbackUsed, false);

  markWaVersionWorking(tier1.version);

  const tier2 = await resolveCompatibleWaVersion({
    fetchWaWeb: async () => {
      throw new Error('wa web endpoint timeout');
    },
    fetchBaileys: async () => ({ version: [2, 3000, 1029000001], isLatest: true }),
  });
  assert.equal(tier2.source, 'fetchLatestBaileysVersion');
  assert.equal(tier2.fallbackUsed, true);

  const tier3 = await resolveCompatibleWaVersion({
    fetchWaWeb: async () => {
      throw new Error('down');
    },
    fetchBaileys: async () => {
      throw new Error('down');
    },
  });
  assert.equal(tier3.source, 'last_known_working');
  assert.equal(tier3.versionString, '2.3000.1030000001');

  // Protocol mismatch detection + safe rollback preserves auth directory
  assert.equal(detectProtocolMismatch(405, 'Connection Failure'), true);
  assert.equal(detectProtocolMismatch(426, 'client outdated'), true);
  assert.equal(detectProtocolMismatch(515, 'restart required'), false);

  recordProtocolMismatchEvent('HTTP 405 client outdated');
  const rb = await executeSafeRollback({ reason: 'Simulated post-update failure', failedTargetVersion: '7.0.1' });
  assert.equal(rb.ok, true);
  assert.equal(rb.restoredWaVersion, '2.3000.1030000001');
  assert.equal(fs.existsSync(path.join(process.env.AUTH_DIR!, 'creds.json')), true);

  // Verify Tier 4 bundled maintainer default when no last_known_working exists
  const db = getDb();
  db.prepare('UPDATE system_update_state SET last_known_working_wa_version = NULL WHERE id = 1').run();
  const tier4 = await resolveCompatibleWaVersion({
    fetchWaWeb: async () => ({ version: [0, 0, 0], isLatest: false }),
    fetchBaileys: async () => ({ version: [0, 0, 0], isLatest: false }),
  });
  assert.equal(tier4.source, 'bundled_maintainer_default');
  assert.deepEqual(tier4.version, BUNDLED_MAINTAINER_WA_VERSION);
});

test('Startinfo auto activation, legacy NULL migration preserving opt-outs, and LID broadcast recipients work', async () => {
  const { sock, sentMessages } = createMockSocket();

  // New user interaction auto-enables announcementOptIn and sends stopinfo notice in first welcome
  const newJid = '628770000001@s.whatsapp.net';
  await handleIncomingMessages(sock, [
    makeTextMsg({ remoteJid: newJid, id: 'INFO-NEW-1', text: 'menu' }),
  ]);
  const newUser = getUserByIdentifier(newJid);
  assert.equal(newUser?.announcementOptIn, true);
  assert.ok(sentMessages.some((m) => m.jid === newJid && m.text.includes('stopinfo')));

  // User types stopinfo via LID alias -> opts out cleanly
  await handleIncomingMessages(sock, [
    makeTextMsg({
      remoteJid: '777888999@lid',
      remoteJidAlt: newJid,
      id: 'INFO-STOP-1',
      text: 'stopinfo',
    }),
  ]);
  assert.equal(getUserByIdentifier(newJid)?.announcementOptIn, false);

  // User types startinfo -> opts back in
  await handleIncomingMessages(sock, [
    makeTextMsg({ remoteJid: newJid, id: 'INFO-START-1', text: 'startinfo' }),
  ]);
  assert.equal(getUserByIdentifier(newJid)?.announcementOptIn, true);

  // Legacy migration test: NULL -> 1 while preserving explicit 0 opt-out + LID-only recipient in broadcast
  const migDir = fs.mkdtempSync(path.join(testRoot, 'startinfo-mig-'));
  const migDbPath = path.join(migDir, 'bot.db');
  const raw = new Database(migDbPath);
  raw.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, jid TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, push_name TEXT,
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, total_usage INTEGER NOT NULL DEFAULT 0,
      successful_jobs INTEGER NOT NULL DEFAULT 0, failed_jobs INTEGER NOT NULL DEFAULT 0,
      sound_sticker_count INTEGER NOT NULL DEFAULT 0, animated_sticker_count INTEGER NOT NULL DEFAULT 0,
      static_sticker_count INTEGER NOT NULL DEFAULT 0, tiktok_count INTEGER NOT NULL DEFAULT 0,
      video_count INTEGER NOT NULL DEFAULT 0, image_count INTEGER NOT NULL DEFAULT 0,
      audio_count INTEGER NOT NULL DEFAULT 0, announcement_opt_in INTEGER,
      welcome_sent INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    INSERT INTO users (id, jid, phone, first_seen, last_seen, announcement_opt_in)
    VALUES
      ('u-null', '628880001@s.whatsapp.net', '628880001', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', NULL),
      ('u-optout', '628880002@s.whatsapp.net', '628880002', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0),
      ('u-lid', '555666777@lid', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1);
  `);
  raw.close();

  const childScript = `
    process.env.DATA_DIR = ${JSON.stringify(migDir)};
    process.env.AUTH_DIR = ${JSON.stringify(path.join(migDir, 'auth'))};
    process.env.TEMP_DIR = ${JSON.stringify(path.join(migDir, 'tmp'))};
    const { getDb } = await import('./src/server/db/database');
    const { getUserByIdentifier } = await import('./src/server/services/userService');
    const { countEligibleRecipients, createDraftBroadcast, listBroadcastRecipients } = await import('./src/server/services/broadcastService');
    getDb();
    const nullUser = getUserByIdentifier('628880001@s.whatsapp.net');
    const optOutUser = getUserByIdentifier('628880002@s.whatsapp.net');
    const eligible = countEligibleRecipients();
    const draft = createDraftBroadcast({ message: 'Info v1.2.5', createdBy: '628111111111' });
    const recips = listBroadcastRecipients(draft.broadcast.broadcastId).map((r) => r.jid);
    console.log(JSON.stringify({
      nullOptIn: nullUser?.announcementOptIn,
      optOutOptIn: optOutUser?.announcementOptIn,
      eligible,
      recips,
    }));
  `;

  const { stdout } = await execFileAsync('node', ['--import', 'tsx', '--input-type=module', '-e', childScript], {
    cwd: process.cwd(),
  });
  const parsed = JSON.parse(stdout.trim().split('\n').pop()!);
  assert.equal(parsed.nullOptIn, true);
  assert.equal(parsed.optOutOptIn, false);
  assert.equal(parsed.eligible, 2);
  assert.ok(parsed.recips.includes('628880001@s.whatsapp.net'));
  assert.ok(parsed.recips.includes('555666777@lid'));
  assert.equal(parsed.recips.includes('628880002@s.whatsapp.net'), false);

  // Sanity check that main process broadcastService also recognizes eligible users
  assert.ok(countEligibleRecipients() >= 1);
  assert.ok(listBroadcastRecipients(createDraftBroadcast({ message: 'Test main', createdBy: '628111111111' }).broadcast.broadcastId).length >= 1);
});

test('Natural Gen Z Indonesian conversation, honest bot identity, emoji cap, and serious errors work', async () => {
  const cfg = getBotConfig();
  assert.equal(isBotIdentityQuestion('kamu bot atau manusia?'), true);
  assert.equal(isBotIdentityQuestion('tolong bikinin stiker'), false);

  const identityReply = formatBotIdentityReply(cfg, '1.2.5');
  assert.ok(/bot otomatis/i.test(identityReply));
  assert.ok(/bukan manusia/i.test(identityReply));

  const prompt = formatVideoChoicePrompt({
    cfg: { ...cfg, emojiLevel: 'low' },
    hasOriginalAudio: true,
    ttlMinutes: 15,
    maxDuration: 10,
    cropMode: 'FIT',
    qualityPreset: 'BALANCED',
  });
  const emojiMatches = prompt.match(/[\p{Extended_Pictographic}]/gu) || [];
  assert.ok(emojiMatches.length <= 2, `Expected <= 2 emojis in low mode, got ${emojiMatches.length}`);

  const serious = formatSeriousErrorReply(cfg, 'Format tidak didukung', true);
  assert.ok(serious.startsWith('Maaf, proses belum berhasil'));
  assert.ok(serious.includes('ulangi'));

  // End-to-end bot identity question through messageHandler
  const { sock, sentMessages } = createMockSocket();
  await handleIncomingMessages(sock, [
    makeTextMsg({ remoteJid: '628770000099@s.whatsapp.net', id: 'IDQ-1', text: 'kamu bot atau manusia?' }),
  ]);
  assert.ok(sentMessages.some((m) => /bot otomatis/i.test(m.text)));
});

test('Smart Health Snapshot, Bounded Job Queue concurrency, and Duplicate Message/Media Guards work', async () => {
  const health = await evaluateAndNotifyHealthAlerts();
  assert.equal(health.database.integrityOk, true);
  assert.equal(health.mediaEngine.ffmpegAvailable, true);
  assert.equal(health.mediaEngine.sharpAvailable, true);
  assert.ok(['HEALTHY', 'DEGRADED', 'CRITICAL'].includes(health.overall));

  // Bounded job queue enforces maxWorkers = 2 across 5 concurrent tasks
  jobQueueService.setMaxWorkersForTest(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      jobQueueService.enqueue(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 25));
        active -= 1;
        return idx;
      })
    )
  );
  assert.ok(peak <= 2, `Expected peak concurrency <= 2, got ${peak}`);
  assert.equal(jobQueueService.getActiveWorkerCount(), 0);

  // Duplicate stanza ID guard
  assert.equal(claimInboundMessageId('DUP-MSG-ID-1'), true);
  assert.equal(claimInboundMessageId('DUP-MSG-ID-1'), false);

  // Duplicate media SHA-256 guard blocks while an active PROCESSING job with same hash exists
  const { user } = upsertUserInteraction({ jid: '628770000555@s.whatsapp.net', incrementUsage: false });
  const hash = computeBufferHash(Buffer.from('identical-video-payload'));
  assert.equal(checkDuplicateMediaHash({ userId: user.id, mediaHash: hash }).isDuplicate, false);
  createStickerJob({
    userId: user.id,
    inputType: 'video',
    sourceType: 'whatsapp_video',
    outputType: 'sound_sticker',
    soundEnabled: true,
    mediaHash: hash,
  });
  assert.equal(checkDuplicateMediaHash({ userId: user.id, mediaHash: hash }).isDuplicate, true);
});

test('REST API v1.2.5 exposes /updates, /system/health, /admins/diagnostics, and config updates safely', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());

  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    const statusRes = await fetch(`${baseUrl}/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { version: string };
    assert.equal(statusJson.version, '1.2.5');

    const setupRes = await fetch(`${baseUrl}/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(setupRes.status, 200);
    const { token } = (await setupRes.json()) as { token: string };
    const authHeader = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const healthRes = await fetch(`${baseUrl}/system/health`, { headers: authHeader });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { health: { database: { integrityOk: boolean } } };
    assert.equal(healthJson.health.database.integrityOk, true);

    const updatesRes = await fetch(`${baseUrl}/updates`, { headers: authHeader });
    assert.equal(updatesRes.status, 200);
    const updatesJson = (await updatesRes.json()) as { state: { currentBaileysVersion: string }; qualityGate: { passed: boolean } };
    assert.ok(updatesJson.state.currentBaileysVersion);
    assert.equal(typeof updatesJson.qualityGate.passed, 'boolean');

    const diagRes = await fetch(`${baseUrl}/admins/diagnostics`, { headers: authHeader });
    assert.equal(diagRes.status, 200);
    const diagJson = (await diagRes.json()) as { diagnostics: { ownerConfigured: boolean } };
    assert.equal(diagJson.diagnostics.ownerConfigured, true);

    const cfgRes = await fetch(`${baseUrl}/config`, {
      method: 'PUT',
      headers: authHeader,
      body: JSON.stringify({
        personality: 'casual_id',
        emojiLevel: 'none',
        baileysAutoUpdateMode: 'manual',
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as {
      config: { personality: string; emojiLevel: string; baileysAutoUpdateMode: string };
    };
    assert.equal(cfgJson.config.personality, 'casual_id');
    assert.equal(cfgJson.config.emojiLevel, 'none');
    assert.equal(cfgJson.config.baileysAutoUpdateMode, 'manual');

    const snapshot = await getSystemHealthSnapshot();
    assert.ok(snapshot.checkedAt);
    assert.ok(getAdminAccessDiagnostics().knownPnLidMappingsCount >= 1);
  } finally {
    server.close();
  }
});
