import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { appConfig } from '../config';
import { createDatabaseBackup, getStorageStats, runRetentionCleanup } from '../db/database';
import { probeMediaCapabilities } from '../media/mediaProcessor';
import {
  addAdminWithSocketResolution,
  getAdminAccessDiagnostics,
  isValidPermission,
  listAdmins,
  listAuditLogs,
  recordAuditLog,
  removeAdmin,
  setAdminPermissions,
} from '../services/adminService';
import { getDirSizeBytes, getSystemHealthSnapshot } from '../services/healthService';
import { getUpdateCenterData, runUpdateCheck, triggerManualRollback } from '../../services/update/update.manager';
import {
  cancelBroadcast,
  confirmAndQueueBroadcast,
  countEligibleRecipients,
  createDraftBroadcast,
  listBroadcastRecipients,
  listBroadcasts,
} from '../services/broadcastService';
import { getBugReportById, getBugStats, listBugReports, updateBugReport } from '../services/bugReportService';
import { getBotConfig, resetWelcomeMessage, updateBotConfig } from '../services/configService';
import { sessionManager } from '../services/sessionService';
import {
  cancelActiveJobById,
  countAllSoundFavorites,
  countTotalQueuedOrActiveJobs,
  deleteUserAndData,
  exportUsersCsv,
  getStickerJobById,
  getStudioJobMetrics,
  getUserByIdentifier,
  getUserStatistics,
  listStickerJobs,
  listUsers,
} from '../services/userService';
import { providerRegistry } from '../../services/providers/provider.registry';
import {
  getNativeSoundStickerTelemetry,
  runNativeEngineSelfTest,
} from '../../services/soundSticker/soundSticker.service';
import { whatsappManager } from '../bot/connectionManager';
import { inspectSoundStickerSupport } from '../bot/soundStickerAdapter';
import type {
  BugStatus,
  CropMode,
  DashboardOverview,
  JobStatus,
  Permission,
  PlatformProviderId,
  QualityPreset,
  SessionState,
  StudioMonitorData,
} from '../../shared/types';
import { createAuthRouter, createRateLimiter, requireDashboardAuth, type AuthenticatedRequest } from './auth';

export function createApiRouter(): Router {
  const router = Router();
  const pairingLimiter = createRateLimiter(10, 60_000);

  // Public sanitized status endpoint (no pairing codes, no phone numbers, no secrets)
  router.get('/status', async (_req, res) => {
    const wa = whatsappManager.getStatus(false);
    const cfg = getBotConfig();
    const media = await probeMediaCapabilities();
    res.json({
      status: 'ok',
      botName: cfg.botName,
      version: appConfig.appVersion,
      whatsappState: wa.connectionState,
      mediaEngineReady: media.ffmpegAvailable && media.libopus && media.sharpAvailable,
      uptimeSeconds: whatsappManager.getUptimeSeconds(),
      maintenanceMode: cfg.maintenanceMode,
    });
  });

  router.use('/auth', createAuthRouter());

  // Protected administrator endpoints
  router.use(requireDashboardAuth);

  router.get('/dashboard/overview', async (_req, res) => {
    const botConfig = getBotConfig();
    const wa = whatsappManager.getStatus(true);
    const mediaCapabilities = await probeMediaCapabilities();
    const soundStickerCompatibility = inspectSoundStickerSupport(
      botConfig.soundStickersEnabled,
      botConfig.soundStickerAllowFallback
    );
    const nativeSoundStickerTelemetry = getNativeSoundStickerTelemetry();
    const providers = providerRegistry.listProviderStatuses();
    const sessionsSummary = sessionManager.getSessionsSummary();
    const userStats = getUserStatistics();
    const bugStats = getBugStats();
    const admins = listAdmins();
    const broadcasts = listBroadcasts(100);
    const storage = getStorageStats();
    const queuedAndActive = countTotalQueuedOrActiveJobs();

    const overview: DashboardOverview = {
      botConfig,
      appVersion: appConfig.appVersion,
      uptimeSeconds: whatsappManager.getUptimeSeconds(),
      whatsapp: wa,
      mediaCapabilities,
      soundStickerCompatibility,
      nativeSoundStickerTelemetry,
      providersSummary: {
        total: providers.length,
        enabled: providers.filter((p) => p.enabled).length,
        supported: providers.filter((p) => p.capability === 'SUPPORTED').length,
      },
      sessionsSummary,
      processing: {
        totalSuccess: userStats.totalSuccess,
        totalFailed: userStats.totalFailed,
        activeProcessing: sessionManager.getProcessingCount(),
        queued: Math.max(sessionsSummary.queued, queuedAndActive),
        activeSessions: sessionsSummary.totalActive,
      },
      system: {
        backend: 'healthy',
        mediaEngine:
          mediaCapabilities.ffmpegAvailable && mediaCapabilities.libopus && mediaCapabilities.sharpAvailable
            ? 'ready'
            : 'degraded',
        whatsapp: wa.connectionState,
        storage,
      },
      administration: {
        adminCount: admins.filter((a) => a.isActive).length,
        userCount: userStats.totalUsers,
        activeUsers7d: userStats.activeWeek,
        newUsersToday: userStats.newToday,
        bugReportCount: bugStats.TOTAL,
        openBugCount: bugStats.NEW + bugStats.REVIEWING + bugStats.IN_PROGRESS,
        broadcastCount: broadcasts.length,
      },
    };
    res.json(overview);
  });

  // Native Sound Sticker Self-Test
  router.post('/sound-sticker/test', async (req: AuthenticatedRequest, res) => {
    const telemetry = await runNativeEngineSelfTest();
    const cfg = getBotConfig();
    const compatibility = inspectSoundStickerSupport(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'TEST_NATIVE_SOUND_STICKER',
      target: 'sound_sticker_engine',
      result: telemetry.lastTestOk ? 'SUCCESS' : 'FAILED',
      details: telemetry.lastTestDetails || undefined,
    });
    res.json({ telemetry, compatibility });
  });

  // Sound Sticker Studio Monitor (v1.2.8)
  router.get('/studio/monitor', async (_req, res) => {
    const [health] = await Promise.all([getSystemHealthSnapshot()]);
    const cfg = getBotConfig();
    const compat = inspectSoundStickerSupport(cfg.soundStickersEnabled, cfg.soundStickerAllowFallback);
    const telemetry = getNativeSoundStickerTelemetry();
    const sessSummary = sessionManager.getSessionsSummary();
    const jobMetrics = getStudioJobMetrics();
    const providers = providerRegistry.listProviderStatuses();
    const recentStudioJobs = listStickerJobs({ limit: 40 })
      .filter((j) => j.inputType === 'image_audio' || j.soundEnabled || j.sourceType === 'whatsapp_batch')
      .slice(0, 20);

    const payload: StudioMonitorData = {
      appVersion: appConfig.appVersion,
      studioEnabled: cfg.studioEnabled,
      checkedAt: new Date().toISOString(),
      jobs: jobMetrics,
      sessions: {
        activeTotal: sessSummary.totalActive,
        activeStudioTotal: sessSummary.activeStudioTotal,
        awaitingAudio: sessSummary.awaitingAudio,
        activeBatchTotal: sessSummary.activeBatchTotal,
      },
      queue: {
        activeWorkers: health.processing.activeWorkers,
        maxWorkers: health.processing.maxWorkers,
        queuedJobs: health.processing.queuedJobs,
        maxQueueSize: health.processing.maxQueueSize,
      },
      storage: {
        dataDir: appConfig.dataDir,
        dbSizeBytes: health.database.dbSizeBytes,
        previewsBytes: getDirSizeBytes(appConfig.stickerPreviewDir),
        favoritesBytes: getDirSizeBytes(appConfig.favoritesDir),
        tempBytes: getDirSizeBytes(appConfig.tempDir),
        favoritesCount: countAllSoundFavorites(),
        diskFreeMb: health.mediaEngine.diskFreeMb,
      },
      audioEngine: {
        healthy:
          health.mediaEngine.ffmpegAvailable && health.mediaEngine.libopus && health.mediaEngine.sharpAvailable,
        ffmpegAvailable: health.mediaEngine.ffmpegAvailable,
        ffprobeAvailable: health.mediaEngine.ffprobeAvailable,
        sharpAvailable: health.mediaEngine.sharpAvailable,
        libopus: health.mediaEngine.libopus,
        libwebpAnim: health.mediaEngine.libwebpAnim,
        nativeField134Ready: compat.nativeProtoField134 && compat.roundTripVerified,
        lastTestOk: telemetry.lastTestOk,
        lastTestAt: telemetry.lastTestAt,
      },
      providers,
      recentStudioJobs,
    };

    res.json(payload);
  });

  router.post('/studio/toggle', (req: AuthenticatedRequest, res) => {
    const current = getBotConfig();
    const nextEnabled =
      typeof req.body?.enabled === 'boolean' ? req.body.enabled : !current.studioEnabled;
    const updated = updateBotConfig({ studioEnabled: nextEnabled });
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'TOGGLE_STUDIO',
      target: 'studio_enabled',
      result: 'SUCCESS',
      details: `studioEnabled=${updated.studioEnabled}`,
    });
    res.json({ studioEnabled: updated.studioEnabled, config: updated });
  });

  // Session Monitoring
  router.get('/sessions', (req, res) => {
    const stateParam = typeof req.query.state === 'string' ? req.query.state : 'ACTIVE';
    const limit = Number.parseInt(String(req.query.limit || '60'), 10) || 60;
    const validStates = new Set([
      'ACTIVE',
      'ALL',
      'MEDIA_RECEIVED',
      'AWAITING_MEDIA_CHOICE',
      'AWAITING_AUDIO',
      'AWAITING_FINAL_CONFIRMATION',
      'STUDIO_IMAGE_CHOICE',
      'STUDIO_SOURCE_CHOICE',
      'STUDIO_AWAITING_MEDIA',
      'STUDIO_AUDIO_EDIT',
      'STUDIO_PREVIEW',
      'BATCH_COLLECTING',
      'QUEUED',
      'PROCESSING',
      'UPLOADING',
      'SENDING',
      'COMPLETED',
      'FAILED',
      'CANCELLED',
      'EXPIRED',
    ]);
    const state = validStates.has(stateParam) ? (stateParam as SessionState | 'ACTIVE' | 'ALL') : 'ACTIVE';
    res.json({
      sessions: sessionManager.listAllMediaSessions({ state, limit }),
      summary: sessionManager.getSessionsSummary(),
    });
  });

  router.post('/sessions/:sessionId/cancel', (req: AuthenticatedRequest, res) => {
    const ok = sessionManager.cancelSessionById(req.params.sessionId, 'CANCELLED');
    if (!ok) {
      res.status(404).json({ error: 'Sesi tidak ditemukan.' });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CANCEL_MEDIA_SESSION',
      target: req.params.sessionId,
      result: 'SUCCESS',
    });
    res.json({ ok: true });
  });

  // Multi-Platform Provider Monitoring & Control
  router.get('/providers', (_req, res) => {
    res.json({ providers: providerRegistry.listProviderStatuses() });
  });

  router.patch('/providers/:provider', (req: AuthenticatedRequest, res) => {
    const providerId = req.params.provider as PlatformProviderId;
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: 'Field enabled (boolean) diperlukan.' });
      return;
    }
    const updated = providerRegistry.setProviderEnabled(providerId, req.body.enabled);
    if (!updated) {
      res.status(404).json({ error: 'Provider tidak ditemukan.' });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'TOGGLE_PROVIDER',
      target: providerId,
      result: 'SUCCESS',
      details: `enabled=${updated.enabled}`,
    });
    res.json({ provider: updated });
  });

  // WhatsApp Pairing & Connection Control
  router.post('/whatsapp/pair', pairingLimiter, async (req: AuthenticatedRequest, res) => {
    const phoneNumber = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '';
    const result = await whatsappManager.requestNewPairingCode(phoneNumber);
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'REQUEST_PAIRING_CODE',
      target: phoneNumber.replace(/\D/g, '').slice(-4) || 'empty',
      result: result.ok ? 'SUCCESS' : 'FAILED',
      details: result.error,
    });
    if (!result.ok && !result.pairingCode) {
      res.status(400).json({ error: result.error || 'Gagal membuat pairing code.' });
      return;
    }
    res.json({
      ok: true,
      pairingCode: result.pairingCode,
      whatsapp: whatsappManager.getStatus(true),
    });
  });

  router.post('/whatsapp/qr-fallback', pairingLimiter, async (req: AuthenticatedRequest, res) => {
    await whatsappManager.switchToQrFallback();
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'SWITCH_QR_FALLBACK',
      target: 'whatsapp',
      result: 'SUCCESS',
    });
    res.json({ ok: true, whatsapp: whatsappManager.getStatus(true) });
  });

  router.post('/whatsapp/reconnect', async (_req, res) => {
    await whatsappManager.stop(false);
    await whatsappManager.start();
    res.json({ ok: true, whatsapp: whatsappManager.getStatus(true) });
  });

  router.post('/whatsapp/disconnect', async (req: AuthenticatedRequest, res) => {
    const clearAuth = Boolean(req.body?.clearAuth);
    await whatsappManager.stop(clearAuth);
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: clearAuth ? 'LOGOUT_WHATSAPP' : 'DISCONNECT_WHATSAPP',
      target: 'whatsapp',
      result: 'SUCCESS',
    });
    res.json({ ok: true, whatsapp: whatsappManager.getStatus(true) });
  });

  // Users & Sticker History
  router.get('/users', (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const filter = (typeof req.query.filter === 'string' ? req.query.filter : 'all') as
      | 'all'
      | 'active'
      | 'new'
      | 'opted_in'
      | 'blocked';
    const sort = (typeof req.query.sort === 'string' ? req.query.sort : 'last_seen') as
      | 'last_seen'
      | 'first_seen'
      | 'total_usage'
      | 'successful_jobs';
    const order = req.query.order === 'asc' ? 'asc' : 'desc';
    const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
    const pageSize = Number.parseInt(String(req.query.pageSize || '20'), 10) || 20;

    res.json({
      ...listUsers({ search, filter, sort, order, page, pageSize }),
      stats: getUserStatistics(),
    });
  });

  router.get('/users/export.csv', (req: AuthenticatedRequest, res) => {
    const csv = exportUsersCsv();
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'EXPORT_USERS_CSV',
      target: 'users',
      result: 'SUCCESS',
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sticker-sound-bot-users.csv"');
    res.send(csv);
  });

  router.get('/users/:id', (req, res) => {
    const user = getUserByIdentifier(req.params.id);
    if (!user) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    const jobs = listStickerJobs({ userId: user.id, limit: 100 });
    res.json({ user, jobs });
  });

  router.delete('/users/:id', (req: AuthenticatedRequest, res) => {
    const deleted = deleteUserAndData(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'DELETE_USER_DATA',
      target: req.params.id,
      result: 'SUCCESS',
    });
    res.json({ ok: true });
  });

  // Job Management
  router.get('/jobs', (req, res) => {
    const limit = Number.parseInt(String(req.query.limit || '50'), 10) || 50;
    const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const status = (typeof req.query.status === 'string' ? req.query.status : 'ALL') as JobStatus | 'ALL';
    const inputType = typeof req.query.inputType === 'string' ? req.query.inputType : undefined;
    res.json({ jobs: listStickerJobs({ userId, search, status, inputType, limit }) });
  });

  router.get('/jobs/:jobId', (req, res) => {
    const job = getStickerJobById(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job tidak ditemukan.' });
      return;
    }
    res.json({ job });
  });

  router.post('/jobs/:jobId/cancel', (req: AuthenticatedRequest, res) => {
    const job = getStickerJobById(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job tidak ditemukan.' });
      return;
    }
    const cancelled = cancelActiveJobById(job.jobId);
    if (job.sessionId) {
      sessionManager.cancelSessionById(job.sessionId, 'CANCELLED');
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CANCEL_JOB',
      target: job.jobId,
      result: cancelled ? 'SUCCESS' : 'FAILED',
    });
    res.json({ ok: cancelled });
  });

  router.get('/previews/:filename', (req, res) => {
    const baseDir = path.resolve(appConfig.stickerPreviewDir);
    const safeName = path.basename(req.params.filename);
    const fullPath = path.resolve(baseDir, safeName);
    if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Preview stiker tidak tersedia.' });
      return;
    }
    res.setHeader('Content-Type', 'image/webp');
    res.sendFile(fullPath);
  });

  // Multi-Admin & Audit Logs
  router.get('/admins', (_req, res) => {
    res.json({ admins: listAdmins() });
  });

  router.get('/admins/diagnostics', (_req, res) => {
    res.json({ diagnostics: getAdminAccessDiagnostics() });
  });

  router.post('/admins', async (req: AuthenticatedRequest, res) => {
    const phoneOrJid = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const pushName = typeof req.body?.pushName === 'string' ? req.body.pushName : null;
    const permissions = Array.isArray(req.body?.permissions)
      ? (req.body.permissions.filter((p: unknown) => typeof p === 'string' && isValidPermission(p)) as Permission[])
      : undefined;

    const result = await addAdminWithSocketResolution({
      phoneOrJid,
      pushName,
      permissions,
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      sock: whatsappManager.getSocket(),
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ admin: result.admin, waRegistered: result.waRegistered });
  });

  router.patch('/admins/:phone/permissions', (req: AuthenticatedRequest, res) => {
    const permissions = Array.isArray(req.body?.permissions)
      ? (req.body.permissions.filter((p: unknown) => typeof p === 'string' && isValidPermission(p)) as Permission[])
      : [];

    const result = setAdminPermissions({
      phoneOrJid: req.params.phone,
      permissions,
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ admin: result.admin });
  });

  router.delete('/admins/:phone', (req: AuthenticatedRequest, res) => {
    const result = removeAdmin({
      phoneOrJid: req.params.phone,
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/audit-logs', (req, res) => {
    const limit = Number.parseInt(String(req.query.limit || '100'), 10) || 100;
    res.json({ logs: listAuditLogs(limit) });
  });

  // Broadcasts / Announcements
  router.get('/broadcasts', (_req, res) => {
    res.json({
      broadcasts: listBroadcasts(50),
      eligibleRecipients: countEligibleRecipients(),
    });
  });

  router.post('/broadcasts', (req: AuthenticatedRequest, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const confirmImmediately = Boolean(req.body?.confirmImmediately);
    if (!message || message.length < 3) {
      res.status(400).json({ error: 'Isi pesan pengumuman minimal 3 karakter.' });
      return;
    }

    const { broadcast, targetCount } = createDraftBroadcast({
      message,
      createdBy: req.dashboardUser || 'admin',
    });

    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CREATE_BROADCAST',
      target: broadcast.broadcastId,
      result: 'SUCCESS',
      details: `Recipients: ${targetCount}`,
    });

    if (confirmImmediately && targetCount > 0) {
      const confirmed = confirmAndQueueBroadcast(broadcast.broadcastId);
      res.status(201).json({ broadcast: confirmed.broadcast || broadcast, targetCount });
      return;
    }

    res.status(201).json({ broadcast, targetCount });
  });

  router.post('/broadcasts/:id/confirm', (req: AuthenticatedRequest, res) => {
    const result = confirmAndQueueBroadcast(req.params.id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CONFIRM_BROADCAST',
      target: req.params.id,
      result: 'SUCCESS',
    });
    res.json({ broadcast: result.broadcast });
  });

  router.post('/broadcasts/:id/cancel', (req: AuthenticatedRequest, res) => {
    const result = cancelBroadcast(req.params.id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CANCEL_BROADCAST',
      target: req.params.id,
      result: 'SUCCESS',
    });
    res.json({ ok: true });
  });

  router.get('/broadcasts/:id/recipients', (req, res) => {
    res.json({ recipients: listBroadcastRecipients(req.params.id, 200) });
  });

  // Bug Reports
  router.get('/bugs', (req, res) => {
    const status = (typeof req.query.status === 'string' ? req.query.status : 'ALL') as BugStatus | 'ALL';
    res.json({
      bugs: listBugReports({ status, limit: 100 }),
      stats: getBugStats(),
    });
  });

  router.patch('/bugs/:bugId', (req: AuthenticatedRequest, res) => {
    const validStatuses: BugStatus[] = ['NEW', 'REVIEWING', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'];
    const status = validStatuses.includes(req.body?.status) ? (req.body.status as BugStatus) : undefined;
    const adminNote = typeof req.body?.adminNote === 'string' ? req.body.adminNote : undefined;

    const updated = updateBugReport({
      bugId: req.params.bugId,
      status,
      adminNote,
    });
    if (!updated) {
      res.status(404).json({ error: 'Laporan bug tidak ditemukan.' });
      return;
    }
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'UPDATE_BUG_REPORT',
      target: updated.bugId,
      result: 'SUCCESS',
      details: `Status: ${updated.status}`,
    });
    res.json({ bug: updated });
  });

  // Bot Configuration & System Maintenance
  router.get('/config', (_req, res) => {
    res.json({ config: getBotConfig() });
  });

  router.put('/config', (req: AuthenticatedRequest, res) => {
    const cropVal = req.body?.defaultCropMode;
    const qualVal = req.body?.defaultQualityPreset;
    const updated = updateBotConfig({
      botName: typeof req.body?.botName === 'string' ? req.body.botName : undefined,
      welcomeTitle: typeof req.body?.welcomeTitle === 'string' ? req.body.welcomeTitle : undefined,
      welcomeMessage: typeof req.body?.welcomeMessage === 'string' ? req.body.welcomeMessage : undefined,
      description: typeof req.body?.description === 'string' ? req.body.description : undefined,
      footer: typeof req.body?.footer === 'string' ? req.body.footer : undefined,
      infoText: typeof req.body?.infoText === 'string' ? req.body.infoText : undefined,
      language: req.body?.language === 'en' ? 'en' : req.body?.language === 'id' ? 'id' : undefined,
      communicationStyle:
        req.body?.communicationStyle === 'formal'
          ? 'formal'
          : req.body?.communicationStyle === 'friendly'
            ? 'friendly'
            : undefined,
      soundStickersEnabled:
        typeof req.body?.soundStickersEnabled === 'boolean' ? req.body.soundStickersEnabled : undefined,
      soundStickerNativeOnly:
        typeof req.body?.soundStickerNativeOnly === 'boolean' ? req.body.soundStickerNativeOnly : undefined,
      soundStickerAllowFallback:
        typeof req.body?.soundStickerAllowFallback === 'boolean'
          ? req.body.soundStickerAllowFallback
          : undefined,
      studioEnabled: typeof req.body?.studioEnabled === 'boolean' ? req.body.studioEnabled : undefined,
      defaultAudioVolume:
        typeof req.body?.defaultAudioVolume === 'number' ? req.body.defaultAudioVolume : undefined,
      defaultAudioNormalize:
        typeof req.body?.defaultAudioNormalize === 'boolean' ? req.body.defaultAudioNormalize : undefined,
      defaultAudioLoop:
        typeof req.body?.defaultAudioLoop === 'boolean' ? req.body.defaultAudioLoop : undefined,
      mediaConfirmationEnabled:
        typeof req.body?.mediaConfirmationEnabled === 'boolean' ? req.body.mediaConfirmationEnabled : undefined,
      defaultVideoMode:
        req.body?.defaultVideoMode === 'animated_sticker' || req.body?.defaultVideoMode === 'sound_sticker_original'
          ? req.body.defaultVideoMode
          : undefined,
      defaultImageMode:
        req.body?.defaultImageMode === 'static_sticker' || req.body?.defaultImageMode === 'sound_sticker_image'
          ? req.body.defaultImageMode
          : undefined,
      sessionTtlSeconds: typeof req.body?.sessionTtlSeconds === 'number' ? req.body.sessionTtlSeconds : undefined,
      maxVideoSizeMb: typeof req.body?.maxVideoSizeMb === 'number' ? req.body.maxVideoSizeMb : undefined,
      maxImageSizeMb: typeof req.body?.maxImageSizeMb === 'number' ? req.body.maxImageSizeMb : undefined,
      maxAudioSizeMb: typeof req.body?.maxAudioSizeMb === 'number' ? req.body.maxAudioSizeMb : undefined,
      maxStickerDuration: typeof req.body?.maxStickerDuration === 'number' ? req.body.maxStickerDuration : undefined,
      maxConcurrentJobsPerUser:
        typeof req.body?.maxConcurrentJobsPerUser === 'number' ? req.body.maxConcurrentJobsPerUser : undefined,
      cooldownSeconds: typeof req.body?.cooldownSeconds === 'number' ? req.body.cooldownSeconds : undefined,
      maxQueueSize: typeof req.body?.maxQueueSize === 'number' ? req.body.maxQueueSize : undefined,
      defaultCropMode:
        cropVal === 'AUTO' ||
        cropVal === 'FIT' ||
        cropVal === 'FILL' ||
        cropVal === 'CENTER' ||
        cropVal === 'CIRCULAR'
          ? (cropVal as CropMode)
          : undefined,
      defaultQualityPreset:
        qualVal === 'SMALL' || qualVal === 'BALANCED' || qualVal === 'HIGH' ? (qualVal as QualityPreset) : undefined,
      maintenanceMode: typeof req.body?.maintenanceMode === 'boolean' ? req.body.maintenanceMode : undefined,
      retentionDays: typeof req.body?.retentionDays === 'number' ? req.body.retentionDays : undefined,
      personality:
        req.body?.personality === 'casual_id' ||
        req.body?.personality === 'friendly' ||
        req.body?.personality === 'formal'
          ? req.body.personality
          : undefined,
      replyStyle:
        req.body?.replyStyle === 'natural' ||
        req.body?.replyStyle === 'concise' ||
        req.body?.replyStyle === 'structured'
          ? req.body.replyStyle
          : undefined,
      emojiLevel:
        req.body?.emojiLevel === 'none' || req.body?.emojiLevel === 'low' || req.body?.emojiLevel === 'medium'
          ? req.body.emojiLevel
          : undefined,
      responseLength:
        req.body?.responseLength === 'short' ||
        req.body?.responseLength === 'medium' ||
        req.body?.responseLength === 'detailed'
          ? req.body.responseLength
          : undefined,
      baileysAutoUpdateEnabled:
        typeof req.body?.baileysAutoUpdateEnabled === 'boolean' ? req.body.baileysAutoUpdateEnabled : undefined,
      baileysUpdateChannel:
        req.body?.baileysUpdateChannel === 'beta' || req.body?.baileysUpdateChannel === 'stable'
          ? req.body.baileysUpdateChannel
          : undefined,
      baileysAutoUpdateMode:
        req.body?.baileysAutoUpdateMode === 'patch' ||
        req.body?.baileysAutoUpdateMode === 'minor' ||
        req.body?.baileysAutoUpdateMode === 'manual'
          ? req.body.baileysAutoUpdateMode
          : undefined,
      baileysAutoDeploy: typeof req.body?.baileysAutoDeploy === 'boolean' ? req.body.baileysAutoDeploy : undefined,
      baileysUpdateCheckIntervalHours:
        typeof req.body?.baileysUpdateCheckIntervalHours === 'number'
          ? req.body.baileysUpdateCheckIntervalHours
          : undefined,
      baileysStagingRequired:
        typeof req.body?.baileysStagingRequired === 'boolean' ? req.body.baileysStagingRequired : undefined,
      baileysAutoRollback:
        typeof req.body?.baileysAutoRollback === 'boolean' ? req.body.baileysAutoRollback : undefined,
    });
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'UPDATE_BOT_CONFIG',
      target: updated.botName,
      result: 'SUCCESS',
    });
    res.json({ config: updated });
  });

  router.post('/config/reset-welcome', (req: AuthenticatedRequest, res) => {
    const config = resetWelcomeMessage();
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'RESET_WELCOME',
      target: 'welcome_message',
      result: 'SUCCESS',
    });
    res.json({ config });
  });

  router.post('/system/backup', async (req: AuthenticatedRequest, res) => {
    const backup = await createDatabaseBackup();
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CREATE_BACKUP',
      target: backup.filename,
      result: 'SUCCESS',
    });
    res.json({ ok: true, filename: backup.filename, sizeBytes: backup.sizeBytes });
  });

  router.post('/system/cleanup', (req: AuthenticatedRequest, res) => {
    const cfg = getBotConfig();
    const result = runRetentionCleanup(cfg.retentionDays);
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'RETENTION_CLEANUP',
      target: `${cfg.retentionDays}d`,
      result: 'SUCCESS',
      details: `Jobs deleted: ${result.deletedJobs}, Previews deleted: ${result.deletedPreviews}`,
    });
    res.json({ ok: true, ...result });
  });

  // Update Center, Baileys Compatibility & Smart Health Monitoring (v1.2.5)
  router.get('/updates', async (_req, res) => {
    const center = await getUpdateCenterData();
    res.json(center);
  });

  router.post('/updates/check', async (req: AuthenticatedRequest, res) => {
    const result = await runUpdateCheck({ actor: req.dashboardUser || 'DASHBOARD' });
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'CHECK_BAILEYS_UPDATE',
      target: result.check.latestVersion || result.check.currentVersion,
      result: result.check.fetchError ? 'FAILED' : 'SUCCESS',
      details: `${result.check.updateTier}: ${result.policy.decision}`,
    });
    res.json(result);
  });

  router.post('/updates/rollback', async (req: AuthenticatedRequest, res) => {
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Manual rollback via Dashboard Update Center';
    const result = await triggerManualRollback(reason, req.dashboardUser || 'DASHBOARD');
    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
      action: 'SAFE_ROLLBACK',
      target: 'baileys_compat',
      result: result.ok ? 'SUCCESS' : 'FAILED',
      details: result.message,
    });
    res.json(result);
  });

  router.get('/system/health', async (_req, res) => {
    const health = await getSystemHealthSnapshot();
    res.json({ health });
  });

  return router;
}
