import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { appConfig } from '../config';
import { getDb, getDbQueryErrorCount, getStorageStats } from '../db/database';
import { probeMediaCapabilities } from '../media/mediaProcessor';
import { whatsappManager } from '../bot/connectionManager';
import type { HealthAlertRecord, HealthStatusLevel, SystemHealthSnapshot } from '../../shared/types';
import { getBotConfig } from './configService';
import { jobQueueService } from './jobQueueService';
import { getProcessingHealthMetrics } from './userService';

const execFileAsync = promisify(execFile);

export type HealthAlertNotifier = (message: string) => Promise<void>;
let alertNotifier: HealthAlertNotifier | null = null;
const lastAlertCooldown = new Map<string, number>();

export function setHealthAlertNotifier(fn: HealthAlertNotifier | null): void {
  alertNotifier = fn;
}

async function checkFfprobeAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffprobe', ['-version'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function getLatestBackupTimestamp(): string | null {
  try {
    const backupDir = path.join(appConfig.dataDir, 'backups');
    if (!fs.existsSync(backupDir)) return null;
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => {
        const stat = fs.statSync(path.join(backupDir, f));
        return stat.mtimeMs;
      })
      .sort((a, b) => b - a);
    return files.length > 0 ? new Date(files[0]).toISOString() : null;
  } catch {
    return null;
  }
}

function countTempFiles(): number {
  try {
    if (!fs.existsSync(appConfig.tempDir)) return 0;
    return fs.readdirSync(appConfig.tempDir).length;
  } catch {
    return 0;
  }
}

export function getDirSizeBytes(dirPath: string): number {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    let total = 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += getDirSizeBytes(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function getDiskSpaceMb(): { freeMb: number | null; totalMb: number | null } {
  try {
    fs.mkdirSync(appConfig.dataDir, { recursive: true });
    const stat = fs.statfsSync(appConfig.dataDir);
    const blockSize = Number(stat.bsize) || 4096;
    const freeMb = Math.round((Number(stat.bavail) * blockSize) / (1024 * 1024));
    const totalMb = Math.round((Number(stat.blocks) * blockSize) / (1024 * 1024));
    return { freeMb, totalMb };
  } catch {
    return { freeMb: null, totalMb: null };
  }
}

export function listRecentHealthAlerts(limit = 20): HealthAlertRecord[] {
  try {
    const db = getDb();
    const rows = db
      .prepare('SELECT * FROM health_alerts ORDER BY id DESC LIMIT ?')
      .all(Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      component: String(r.component) as HealthAlertRecord['component'],
      severity: String(r.severity) as HealthAlertRecord['severity'],
      message: String(r.message),
      resolved: Boolean(r.resolved),
      notifiedOwner: Boolean(r.notified_owner),
      createdAt: String(r.created_at),
    }));
  } catch {
    return [];
  }
}

export async function getSystemHealthSnapshot(): Promise<SystemHealthSnapshot> {
  const checkedAt = new Date().toISOString();
  const cfg = getBotConfig();
  const wa = whatsappManager.getStatus(false);
  const [mediaCaps, ffprobeAvailable] = await Promise.all([probeMediaCapabilities(), checkFfprobeAvailable()]);
  const procMetrics = getProcessingHealthMetrics();
  const storage = getStorageStats();
  const disk = getDiskSpaceMb();

  let integrityOk = false;
  try {
    const db = getDb();
    db.prepare('SELECT 1').get();
    const check = db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
    integrityOk = check?.quick_check === 'ok';
  } catch {
    integrityOk = false;
  }

  const waHealth: HealthStatusLevel =
    wa.compatibilityStatus === 'MISMATCH_DETECTED' || wa.reconnectAttempts >= 6
      ? 'CRITICAL'
      : wa.connectionState !== 'connected'
        ? 'DEGRADED'
        : 'HEALTHY';

  const mediaHealth: HealthStatusLevel =
    !mediaCaps.ffmpegAvailable || !mediaCaps.libopus || !mediaCaps.sharpAvailable
      ? 'CRITICAL'
      : (disk.freeMb !== null && disk.freeMb < 150) || !ffprobeAvailable
        ? 'DEGRADED'
        : 'HEALTHY';

  const dbHealth: HealthStatusLevel =
    !integrityOk || !storage.writable
      ? 'CRITICAL'
      : getDbQueryErrorCount() > 5
        ? 'DEGRADED'
        : 'HEALTHY';

  const activeWorkers = jobQueueService.getActiveWorkerCount();
  const queuedJobs = jobQueueService.getQueuedWorkerCount();
  const processingHealth: HealthStatusLevel =
    procMetrics.stuckJobsCount > 0 || queuedJobs >= Math.max(1, cfg.maxQueueSize - 1)
      ? 'DEGRADED'
      : procMetrics.failedJobs24h >= 10
        ? 'DEGRADED'
        : 'HEALTHY';

  const levels: HealthStatusLevel[] = [waHealth, mediaHealth, dbHealth, processingHealth];
  const overall: HealthStatusLevel = levels.includes('CRITICAL')
    ? 'CRITICAL'
    : levels.includes('DEGRADED')
      ? 'DEGRADED'
      : 'HEALTHY';

  return {
    overall,
    checkedAt,
    uptimeSeconds: whatsappManager.getUptimeSeconds(),
    whatsapp: {
      status: waHealth,
      connectionState: wa.connectionState,
      reconnectAttempts: wa.reconnectAttempts,
      lastConnectionUpdateAt: wa.lastConnectionUpdateAt || null,
      lastIncomingMessageAt: wa.lastIncomingMessageAt || null,
      lastHandledMessageAt: wa.lastHandledMessageAt || null,
      lastDisconnectReason: wa.lastDisconnectReason,
      waWebVersion: wa.waWebVersion || null,
      compatibilityStatus: wa.compatibilityStatus || null,
    },
    processing: {
      status: processingHealth,
      activeWorkers,
      maxWorkers: jobQueueService.getMaxWorkers(),
      queuedJobs,
      maxQueueSize: cfg.maxQueueSize,
      averageDurationMs: procMetrics.averageDurationMs,
      failedJobs24h: procMetrics.failedJobs24h,
      stuckJobsCount: procMetrics.stuckJobsCount,
      lastSuccessAt: procMetrics.lastSuccessAt,
    },
    mediaEngine: {
      status: mediaHealth,
      ffmpegAvailable: mediaCaps.ffmpegAvailable,
      ffmpegVersion: mediaCaps.ffmpegVersion,
      ffprobeAvailable,
      sharpAvailable: mediaCaps.sharpAvailable,
      libopus: mediaCaps.libopus,
      libwebpAnim: mediaCaps.libwebpAnim,
      tempFileCount: countTempFiles(),
      diskFreeMb: disk.freeMb,
      diskTotalMb: disk.totalMb,
    },
    database: {
      status: dbHealth,
      writable: storage.writable,
      dbSizeBytes: storage.dbSizeBytes,
      queryErrorCount: getDbQueryErrorCount(),
      integrityOk,
      lastBackupAt: getLatestBackupTimestamp(),
    },
    alerts: listRecentHealthAlerts(20),
  };
}

export async function evaluateAndNotifyHealthAlerts(): Promise<SystemHealthSnapshot> {
  const snapshot = await getSystemHealthSnapshot();
  const candidates: Array<{ component: HealthAlertRecord['component']; severity: 'WARNING' | 'CRITICAL'; message: string }> = [];

  if (snapshot.mediaEngine.status === 'CRITICAL') {
    candidates.push({
      component: 'media_engine',
      severity: 'CRITICAL',
      message: 'Media Engine kritis: FFmpeg, Opus, atau Sharp tidak siap.',
    });
  } else if (snapshot.mediaEngine.diskFreeMb !== null && snapshot.mediaEngine.diskFreeMb < 150) {
    candidates.push({
      component: 'media_engine',
      severity: 'WARNING',
      message: `Ruang disk tersisa rendah (${snapshot.mediaEngine.diskFreeMb} MB).`,
    });
  }

  if (snapshot.database.status === 'CRITICAL') {
    candidates.push({
      component: 'database',
      severity: 'CRITICAL',
      message: 'Database kritis: gagal tulis atau integritas SQLite bermasalah.',
    });
  }

  if (snapshot.processing.stuckJobsCount > 0) {
    candidates.push({
      component: 'processing',
      severity: 'WARNING',
      message: `${snapshot.processing.stuckJobsCount} job terdeteksi macet > 5 menit.`,
    });
  }

  const db = getDb();
  const now = new Date().toISOString();
  const notifiedMessages: string[] = [];

  for (const item of candidates) {
    const key = `${item.component}:${item.severity}`;
    const lastSent = lastAlertCooldown.get(key) || 0;
    if (Date.now() - lastSent < 30 * 60 * 1000) continue;

    lastAlertCooldown.set(key, Date.now());
    db.prepare(`
      INSERT INTO health_alerts (component, severity, message, resolved, notified_owner, created_at)
      VALUES (?, ?, ?, 0, ?, ?)
    `).run(item.component, item.severity, item.message, alertNotifier ? 1 : 0, now);
    notifiedMessages.push(`[${item.severity}] ${item.message}`);
  }

  if (notifiedMessages.length > 0 && alertNotifier) {
    await alertNotifier(`⚠️ *Health Alert Sistem*\n${notifiedMessages.join('\n')}`).catch(() => {});
  }

  return snapshot;
}

export function formatCompactHealthSummary(snapshot: SystemHealthSnapshot, detailed = false): string {
  const icon = snapshot.overall === 'HEALTHY' ? '🟢' : snapshot.overall === 'DEGRADED' ? '🟡' : '🔴';
  const lines = [
    `*SYSTEM HEALTH ${icon} (${snapshot.overall})*`,
    `• WhatsApp: ${snapshot.whatsapp.connectionState.toUpperCase()} (${snapshot.whatsapp.waWebVersion || 'auto'})`,
    `• Workers: ${snapshot.processing.activeWorkers}/${snapshot.processing.maxWorkers} aktif · Antrean: ${snapshot.processing.queuedJobs}`,
    `• Media Engine: ${snapshot.mediaEngine.ffmpegAvailable && snapshot.mediaEngine.libopus ? 'FFmpeg + Opus + Sharp Siap' : 'Bermasalah'}`,
    `• Database: ${snapshot.database.integrityOk && snapshot.database.writable ? 'OK' : 'Bermasalah'} (${(snapshot.database.dbSizeBytes / 1024).toFixed(0)} KB)`,
  ];
  if (detailed) {
    lines.push(
      `• Rata-rata proses: ${snapshot.processing.averageDurationMs}ms · Gagal 24j: ${snapshot.processing.failedJobs24h} · Stuck: ${snapshot.processing.stuckJobsCount}`,
      `• Temp files: ${snapshot.mediaEngine.tempFileCount}${snapshot.mediaEngine.diskFreeMb != null ? ` · Disk bebas: ${snapshot.mediaEngine.diskFreeMb} MB` : ''}`,
      `• Reconnect attempts: ${snapshot.whatsapp.reconnectAttempts} · Compat: ${snapshot.whatsapp.compatibilityStatus || 'UNKNOWN'}`
    );
  }
  return lines.join('\n');
}
