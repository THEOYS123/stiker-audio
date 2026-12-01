import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { appConfig } from '../config';
import { createDatabaseBackup, getDb, getStorageStats, runRetentionCleanup } from '../db/database';
import { probeMediaCapabilities } from '../media/mediaProcessor';
import {
  addAdmin,
  isValidPermission,
  listAdmins,
  listAuditLogs,
  recordAuditLog,
  removeAdmin,
  setAdminPermissions,
} from '../services/adminService';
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
  deleteUserAndData,
  exportUsersCsv,
  getStickerJobById,
  getUserByIdentifier,
  getUserStatistics,
  listStickerJobs,
  listUsers,
} from '../services/userService';
import { whatsappManager } from '../bot/connectionManager';
import { inspectSoundStickerSupport } from '../bot/soundStickerAdapter';
import type { BugStatus, DashboardOverview, Permission } from '../../shared/types';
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
    const userStats = getUserStatistics();
    const bugStats = getBugStats();
    const admins = listAdmins();
    const broadcasts = listBroadcasts(100);
    const storage = getStorageStats();
    const db = getDb();
    const queuedRow = db.prepare("SELECT COUNT(*) as cnt FROM sticker_jobs WHERE status = 'QUEUED'").get() as {
      cnt: number;
    };

    const overview: DashboardOverview = {
      botConfig,
      appVersion: appConfig.appVersion,
      uptimeSeconds: whatsappManager.getUptimeSeconds(),
      whatsapp: wa,
      mediaCapabilities,
      soundStickerCompatibility,
      processing: {
        totalSuccess: userStats.totalSuccess,
        totalFailed: userStats.totalFailed,
        activeProcessing: sessionManager.getProcessingCount(),
        queued: queuedRow.cnt || 0,
        activeSessions: sessionManager.getActiveCount(),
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

  router.get('/jobs', (req, res) => {
    const limit = Number.parseInt(String(req.query.limit || '50'), 10) || 50;
    const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
    res.json({ jobs: listStickerJobs({ userId, limit }) });
  });

  router.get('/jobs/:jobId', (req, res) => {
    const job = getStickerJobById(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job tidak ditemukan.' });
      return;
    }
    res.json({ job });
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

  router.post('/admins', (req: AuthenticatedRequest, res) => {
    const phoneOrJid = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const pushName = typeof req.body?.pushName === 'string' ? req.body.pushName : null;
    const permissions = Array.isArray(req.body?.permissions)
      ? (req.body.permissions.filter((p: unknown) => typeof p === 'string' && isValidPermission(p)) as Permission[])
      : undefined;

    const result = addAdmin({
      phoneOrJid,
      pushName,
      permissions,
      actorJid: 'DASHBOARD',
      actorPhone: req.dashboardUser || 'admin',
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ admin: result.admin });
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
      soundStickerAllowFallback:
        typeof req.body?.soundStickerAllowFallback === 'boolean'
          ? req.body.soundStickerAllowFallback
          : undefined,
      maintenanceMode: typeof req.body?.maintenanceMode === 'boolean' ? req.body.maintenanceMode : undefined,
      retentionDays: typeof req.body?.retentionDays === 'number' ? req.body.retentionDays : undefined,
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

  return router;
}
