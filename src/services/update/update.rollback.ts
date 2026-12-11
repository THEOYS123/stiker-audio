import { recordAuditLog } from '../../server/services/adminService';
import { getBotConfig } from '../../server/services/configService';
import {
  getSystemUpdateState,
  readCurrentPackageVersions,
  recordUpdateHistory,
  updateSystemUpdateState,
} from './update.logger';

export type RollbackNotifier = (text: string) => Promise<void>;

let rollbackNotifier: RollbackNotifier | null = null;

export function setRollbackNotifier(fn: RollbackNotifier | null): void {
  rollbackNotifier = fn;
}

export async function executeSafeRollback(params: {
  reason: string;
  failedTargetVersion?: string;
  actor?: string;
}): Promise<{ ok: boolean; restoredWaVersion: string | null; restoredBaileysVersion: string; message: string }> {
  const cfg = getBotConfig();
  const current = getSystemUpdateState();
  const pkg = readCurrentPackageVersions();
  const restoredWaVersion = current.lastKnownWorkingWaVersion || null;
  const restoredBaileysVersion = pkg.installedBaileys;

  updateSystemUpdateState({
    updateStatus: 'ROLLED_BACK',
    lastFailureReason: params.reason,
    waWebVersion: restoredWaVersion,
    waWebSource: restoredWaVersion ? 'rollback_last_known_working' : current.waWebSource,
    compatibilityStatus: restoredWaVersion ? 'FALLBACK_ACTIVE' : 'MISMATCH_DETECTED',
    compatibilityNote: `Rollback aman dijalankan: ${params.reason}`,
  });

  recordUpdateHistory({
    previousBaileysVersion: restoredBaileysVersion,
    targetBaileysVersion: params.failedTargetVersion || current.latestBaileysVersion || restoredBaileysVersion,
    updateType: current.updateTier || 'PATCH',
    changelog: `Auto-rollback dipicu (auth & database Railway Volume tetap aman).`,
    testStatus: 'FAILED',
    deploymentStatus: 'ROLLED_BACK',
    finalResult: params.reason,
    rollbackFromVersion: params.failedTargetVersion || current.latestBaileysVersion || null,
    rollbackReason: params.reason,
  });

  recordAuditLog({
    actorJid: 'SYSTEM_UPDATER',
    actorPhone: params.actor || 'SYSTEM',
    action: 'UPDATE_ROLLBACK',
    target: restoredBaileysVersion,
    result: 'SUCCESS',
    details: params.reason,
  });

  const alertText =
    `⚠️ *Update Rollback Dipicu*\n` +
    `• Baileys aktif tetap: ${restoredBaileysVersion}\n` +
    `• WA Web dikembalikan ke: ${restoredWaVersion || 'bundled default'}\n` +
    `• Alasan: ${params.reason}\n` +
    `• Auth & Database Volume: Aman (tidak terhapus)`;

  if (rollbackNotifier && cfg.baileysAutoRollback) {
    await rollbackNotifier(alertText).catch(() => {});
  }

  return {
    ok: true,
    restoredWaVersion,
    restoredBaileysVersion,
    message: alertText,
  };
}
