import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { appConfig, validateSoundStickerConfig } from './src/server/config';
import { getDb, runRetentionCleanup } from './src/server/db/database';
import { logger, sanitizeErrorMessage } from './src/server/logger';
import { ensureInitialOwner } from './src/server/services/adminService';
import { setBroadcastSender } from './src/server/services/broadcastService';
import { setBugNotifier } from './src/server/services/bugReportService';
import { getBotConfig } from './src/server/services/configService';
import { createApiRouter } from './src/server/routes/api';
import { whatsappManager } from './src/server/bot/connectionManager';
import { handleIncomingMessages } from './src/server/bot/messageHandler';
import { verifyNativeSoundStickerEngine } from './src/services/soundSticker/soundSticker.compatibility';
import { sessionManager } from './src/server/services/sessionService';
import { providerRegistry } from './src/services/providers/provider.registry';
import { evaluateAndNotifyHealthAlerts, setHealthAlertNotifier } from './src/server/services/healthService';
import { setUpdateOwnerNotifier, startScheduledUpdateChecks } from './src/services/update/update.manager';

async function bootstrapServer() {
  // Initialize SQLite database & initial configuration/owner
  getDb();
  ensureInitialOwner();
  providerRegistry.ensureSeeded();
  const recovery = sessionManager.recoverSessionsOnStartup();
  logger.info(recovery, 'Media session recovery completed at startup');
  const cfg = getBotConfig();

  const soundCfgValidation = validateSoundStickerConfig(appConfig);
  const nativeVerification = verifyNativeSoundStickerEngine();
  if (!soundCfgValidation.valid || !nativeVerification.ok) {
    logger.error(
      {
        configValid: soundCfgValidation.valid,
        configErrors: soundCfgValidation.errors,
        nativeEngineOk: nativeVerification.ok,
        nativeErrors: nativeVerification.errors,
        baileysVersion: nativeVerification.baileysVersion,
      },
      'Native Sound Sticker configuration or Baileys protobuf verification FAILED at startup'
    );
  } else {
    logger.info(
      {
        baileysVersion: nativeVerification.baileysVersion,
        field134: nativeVerification.nativeProtoField134,
        stickerAudioField26: nativeVerification.stickerAudioField26,
        normalizeUnwrapsField134: nativeVerification.normalizeUnwrapsField134,
        relayMediaTypePatched: nativeVerification.relayMediaTypePatched,
        reportingField134Patched: nativeVerification.reportingField134Patched,
        roundTripVerified: nativeVerification.roundTripVerified,
        soundStickersEnabled: cfg.soundStickersEnabled,
        allowFallback: cfg.soundStickerAllowFallback,
      },
      'Native Sound Sticker Engine verified ready'
    );
  }

  // Periodic retention cleanup (once at boot + every 12h)
  runRetentionCleanup(cfg.retentionDays);
  const cleanupInterval = setInterval(() => {
    try {
      const current = getBotConfig();
      runRetentionCleanup(current.retentionDays);
    } catch (err) {
      logger.warn({ err: sanitizeErrorMessage(err) }, 'Retention cleanup failed');
    }
  }, 12 * 60 * 60 * 1000);
  cleanupInterval.unref();

  // Wire WhatsApp bot handlers
  whatsappManager.setMessageHandler(handleIncomingMessages);
  setBroadcastSender(async (jid, message) => {
    await whatsappManager.sendTextMessage(jid, message);
  });
  setBugNotifier(async (jid, text) => {
    await whatsappManager.sendTextMessage(jid, text);
  });
  const ownerAlertHandler = async (message: string) => {
    await whatsappManager.sendOwnerAlert(message);
  };
  setUpdateOwnerNotifier(ownerAlertHandler);
  setHealthAlertNotifier(ownerAlertHandler);
  startScheduledUpdateChecks();

  const healthInterval = setInterval(() => {
    evaluateAndNotifyHealthAlerts().catch((err) => {
      logger.warn({ err: sanitizeErrorMessage(err) }, 'Periodic health alert evaluation failed');
    });
  }, 10 * 60 * 1000);
  healthInterval.unref();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Railway / Platform Healthcheck
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'STICKER SOUND BOT',
      version: appConfig.appVersion,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', createApiRouter());

  // Frontend Vite dev middleware or production static assets
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'));
  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(appConfig.port, '0.0.0.0', () => {
    logger.info(
      {
        port: appConfig.port,
        mode: isProd ? 'production' : 'development',
        dataDir: appConfig.dataDir,
      },
      'STICKER SOUND BOT server started'
    );
  });

  // Start persistent WhatsApp connection if auth exists OR WA_PHONE_NUMBER is configured
  const hasSavedAuth = fs.existsSync(path.join(appConfig.authDir, 'creds.json'));
  if (hasSavedAuth || appConfig.waPhoneNumber) {
    whatsappManager.start().catch((err) => {
      logger.error({ err: sanitizeErrorMessage(err) }, 'Initial WhatsApp startup failed');
    });
  } else {
    logger.info('WhatsApp idle: awaiting pairing phone number via WA_PHONE_NUMBER or admin dashboard');
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down STICKER SOUND BOT');
    await whatsappManager.stop(false);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrapServer().catch((err) => {
  logger.error({ err: sanitizeErrorMessage(err) }, 'Fatal server startup error');
  process.exit(1);
});
