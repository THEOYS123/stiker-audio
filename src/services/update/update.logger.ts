import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../../server/config';
import { getDb } from '../../server/db/database';
import { logger } from '../../server/logger';
import { getBotConfig } from '../../server/services/configService';
import type { SystemUpdateState, UpdateHistoryRecord, UpdateSemverTier } from '../../shared/types';

export function readCurrentPackageVersions(): {
  declaredBaileys: string;
  installedBaileys: string;
  lockfileBaileys: string | null;
} {
  let declaredBaileys = '7.0.0';
  let installedBaileys = '7.0.0';
  let lockfileBaileys: string | null = null;

  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    if (pkg.dependencies?.['@whiskeysockets/baileys']) {
      declaredBaileys = pkg.dependencies['@whiskeysockets/baileys'].replace(/^[^0-9]*/, '') || '7.0.0';
    }
  } catch {
    // Ignore
  }

  try {
    const modPkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'node_modules/@whiskeysockets/baileys/package.json'), 'utf8')
    ) as { version?: string };
    if (modPkg.version) {
      installedBaileys = modPkg.version;
    }
  } catch {
    installedBaileys = declaredBaileys;
  }

  try {
    const lockPath = path.resolve(process.cwd(), 'package-lock.json');
    if (fs.existsSync(lockPath)) {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
        packages?: Record<string, { version?: string }>;
      };
      lockfileBaileys = lock.packages?.['node_modules/@whiskeysockets/baileys']?.version || null;
    }
  } catch {
    lockfileBaileys = null;
  }

  return { declaredBaileys, installedBaileys, lockfileBaileys };
}

export function recordUpdateHistory(entry: {
  previousBaileysVersion: string;
  targetBaileysVersion: string;
  previousAppVersion?: string;
  targetAppVersion?: string;
  updateType: UpdateSemverTier;
  changelog?: string | null;
  testStatus: UpdateHistoryRecord['testStatus'];
  deploymentStatus: UpdateHistoryRecord['deploymentStatus'];
  finalResult: string;
  rollbackFromVersion?: string | null;
  rollbackReason?: string | null;
}): UpdateHistoryRecord {
  const db = getDb();
  const id = `UPD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const prevApp = entry.previousAppVersion || appConfig.appVersion;
  const targetApp = entry.targetAppVersion || appConfig.appVersion;

  db.prepare(`
    INSERT INTO update_history (
      id, previous_baileys_version, target_baileys_version,
      previous_app_version, target_app_version, update_type,
      changelog, test_status, deployment_status, final_result,
      rollback_from_version, rollback_reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    entry.previousBaileysVersion,
    entry.targetBaileysVersion,
    prevApp,
    targetApp,
    entry.updateType,
    entry.changelog ?? null,
    entry.testStatus,
    entry.deploymentStatus,
    entry.finalResult,
    entry.rollbackFromVersion ?? null,
    entry.rollbackReason ?? null,
    createdAt
  );

  logger.info(
    {
      updateId: id,
      from: entry.previousBaileysVersion,
      to: entry.targetBaileysVersion,
      tier: entry.updateType,
      deploymentStatus: entry.deploymentStatus,
      testStatus: entry.testStatus,
    },
    'Update history entry recorded'
  );

  return {
    id,
    previousBaileysVersion: entry.previousBaileysVersion,
    targetBaileysVersion: entry.targetBaileysVersion,
    previousAppVersion: prevApp,
    targetAppVersion: targetApp,
    updateType: entry.updateType,
    changelog: entry.changelog ?? null,
    testStatus: entry.testStatus,
    deploymentStatus: entry.deploymentStatus,
    finalResult: entry.finalResult,
    rollbackFromVersion: entry.rollbackFromVersion ?? null,
    rollbackReason: entry.rollbackReason ?? null,
    createdAt,
  };
}

export function listUpdateHistory(limit = 30): UpdateHistoryRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM update_history ORDER BY created_at DESC LIMIT ?')
    .all(Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    previousBaileysVersion: String(r.previous_baileys_version),
    targetBaileysVersion: String(r.target_baileys_version),
    previousAppVersion: String(r.previous_app_version),
    targetAppVersion: String(r.target_app_version),
    updateType: (String(r.update_type) as UpdateSemverTier) || 'NONE',
    changelog: r.changelog ? String(r.changelog) : null,
    testStatus: (String(r.test_status) as UpdateHistoryRecord['testStatus']) || 'PENDING',
    deploymentStatus: (String(r.deployment_status) as UpdateHistoryRecord['deploymentStatus']) || 'CHECK_ONLY',
    finalResult: String(r.final_result),
    rollbackFromVersion: r.rollback_from_version ? String(r.rollback_from_version) : null,
    rollbackReason: r.rollback_reason ? String(r.rollback_reason) : null,
    createdAt: String(r.created_at),
  }));
}

export function updateSystemUpdateState(
  patch: Partial<{
    currentBaileysVersion: string;
    latestBaileysVersion: string | null;
    updateAvailable: boolean;
    updateTier: UpdateSemverTier;
    updateStatus: string;
    lastUpdateCheck: string | null;
    lastSuccessfulDeploy: string | null;
    lastFailureReason: string | null;
    waWebVersion: string | null;
    waWebSource: string | null;
    waWebFetchedAt: string | null;
    lastKnownWorkingWaVersion: string | null;
    lastKnownWorkingWaAt: string | null;
    compatibilityStatus: SystemUpdateState['compatibilityStatus'];
    compatibilityNote: string | null;
  }>
): SystemUpdateState {
  const db = getDb();
  const current = getSystemUpdateState();
  const next = {
    currentBaileysVersion: patch.currentBaileysVersion ?? current.currentBaileysVersion,
    latestBaileysVersion:
      patch.latestBaileysVersion !== undefined ? patch.latestBaileysVersion : current.latestBaileysVersion,
    updateAvailable: patch.updateAvailable !== undefined ? patch.updateAvailable : current.updateAvailable,
    updateTier: patch.updateTier ?? current.updateTier,
    updateStatus: patch.updateStatus ?? current.updateStatus,
    lastUpdateCheck: patch.lastUpdateCheck !== undefined ? patch.lastUpdateCheck : current.lastUpdateCheck,
    lastSuccessfulDeploy:
      patch.lastSuccessfulDeploy !== undefined ? patch.lastSuccessfulDeploy : current.lastSuccessfulDeploy,
    lastFailureReason:
      patch.lastFailureReason !== undefined ? patch.lastFailureReason : current.lastFailureReason,
    waWebVersion: patch.waWebVersion !== undefined ? patch.waWebVersion : current.waWebVersion,
    waWebSource: patch.waWebSource !== undefined ? patch.waWebSource : current.waWebSource,
    waWebFetchedAt: patch.waWebFetchedAt !== undefined ? patch.waWebFetchedAt : current.waWebFetchedAt,
    lastKnownWorkingWaVersion:
      patch.lastKnownWorkingWaVersion !== undefined
        ? patch.lastKnownWorkingWaVersion
        : current.lastKnownWorkingWaVersion,
    lastKnownWorkingWaAt:
      patch.lastKnownWorkingWaAt !== undefined ? patch.lastKnownWorkingWaAt : current.lastKnownWorkingWaAt,
    compatibilityStatus: patch.compatibilityStatus ?? current.compatibilityStatus,
    compatibilityNote:
      patch.compatibilityNote !== undefined ? patch.compatibilityNote : current.compatibilityNote,
  };

  db.prepare(`
    UPDATE system_update_state SET
      current_baileys_version = ?,
      latest_baileys_version = ?,
      update_available = ?,
      update_tier = ?,
      update_status = ?,
      last_update_check = ?,
      last_successful_deploy = ?,
      last_failure_reason = ?,
      wa_web_version = ?,
      wa_web_source = ?,
      wa_web_fetched_at = ?,
      last_known_working_wa_version = ?,
      last_known_working_wa_at = ?,
      compatibility_status = ?,
      compatibility_note = ?
    WHERE id = 1
  `).run(
    next.currentBaileysVersion,
    next.latestBaileysVersion,
    next.updateAvailable ? 1 : 0,
    next.updateTier,
    next.updateStatus,
    next.lastUpdateCheck,
    next.lastSuccessfulDeploy,
    next.lastFailureReason,
    next.waWebVersion,
    next.waWebSource,
    next.waWebFetchedAt,
    next.lastKnownWorkingWaVersion,
    next.lastKnownWorkingWaAt,
    next.compatibilityStatus,
    next.compatibilityNote
  );

  return getSystemUpdateState();
}

export function getSystemUpdateState(): SystemUpdateState {
  const db = getDb();
  const versions = readCurrentPackageVersions();
  const cfg = getBotConfig();
  const row = db.prepare('SELECT * FROM system_update_state WHERE id = 1').get() as
    | Record<string, unknown>
    | undefined;

  const policySummary = `Channel: ${cfg.baileysUpdateChannel} · Auto Mode: ${cfg.baileysAutoUpdateMode.toUpperCase()} · Staging Gate: ${cfg.baileysStagingRequired ? 'ON' : 'OFF'} · Auto Rollback: ${cfg.baileysAutoRollback ? 'ON' : 'OFF'}`;

  if (!row) {
    return {
      currentAppVersion: appConfig.appVersion,
      currentBaileysVersion: versions.installedBaileys,
      lockfileBaileysVersion: versions.lockfileBaileys,
      latestBaileysVersion: null,
      updateAvailable: false,
      updateTier: 'NONE',
      updateStatus: 'IDLE',
      lastUpdateCheck: null,
      lastSuccessfulDeploy: null,
      lastFailureReason: null,
      waWebVersion: null,
      waWebSource: null,
      waWebFetchedAt: null,
      lastKnownWorkingWaVersion: null,
      lastKnownWorkingWaAt: null,
      compatibilityStatus: 'UNKNOWN',
      compatibilityNote: null,
      policySummary,
    };
  }

  return {
    currentAppVersion: appConfig.appVersion,
    currentBaileysVersion: versions.installedBaileys,
    lockfileBaileysVersion: versions.lockfileBaileys,
    latestBaileysVersion: row.latest_baileys_version ? String(row.latest_baileys_version) : null,
    updateAvailable: Boolean(row.update_available),
    updateTier: (String(row.update_tier) as UpdateSemverTier) || 'NONE',
    updateStatus: String(row.update_status || 'IDLE'),
    lastUpdateCheck: row.last_update_check ? String(row.last_update_check) : null,
    lastSuccessfulDeploy: row.last_successful_deploy ? String(row.last_successful_deploy) : null,
    lastFailureReason: row.last_failure_reason ? String(row.last_failure_reason) : null,
    waWebVersion: row.wa_web_version ? String(row.wa_web_version) : null,
    waWebSource: row.wa_web_source ? String(row.wa_web_source) : null,
    waWebFetchedAt: row.wa_web_fetched_at ? String(row.wa_web_fetched_at) : null,
    lastKnownWorkingWaVersion: row.last_known_working_wa_version ? String(row.last_known_working_wa_version) : null,
    lastKnownWorkingWaAt: row.last_known_working_wa_at ? String(row.last_known_working_wa_at) : null,
    compatibilityStatus:
      (String(row.compatibility_status) as SystemUpdateState['compatibilityStatus']) || 'UNKNOWN',
    compatibilityNote: row.compatibility_note ? String(row.compatibility_note) : null,
    policySummary,
  };
}
