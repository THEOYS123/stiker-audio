import { getBotConfig } from '../../server/services/configService';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { buildBaileysUpdatePlan, type BaileysUpdatePlan } from './baileys.update';
import { checkLatestBaileysRelease, type BaileysCheckResult } from './update.checker';
import {
  getSystemUpdateState,
  listUpdateHistory,
  recordUpdateHistory,
  updateSystemUpdateState,
} from './update.logger';
import { executeSafeRollback, setRollbackNotifier } from './update.rollback';
import { evaluateUpdatePolicy, runQualityPrecheck, type PolicyEvaluationResult, type QualityGateReport } from './update.validator';
import type { SystemUpdateState, UpdateHistoryRecord } from '../../shared/types';

export interface RunUpdateCheckResponse {
  state: SystemUpdateState;
  check: BaileysCheckResult;
  policy: PolicyEvaluationResult;
  qualityGate: QualityGateReport;
  plan: BaileysUpdatePlan;
  historyEntry: UpdateHistoryRecord;
}

export type UpdateOwnerNotifier = (message: string) => Promise<void>;

let ownerNotifier: UpdateOwnerNotifier | null = null;
let scheduledCheckTimer: NodeJS.Timeout | null = null;

export function setUpdateOwnerNotifier(fn: UpdateOwnerNotifier | null): void {
  ownerNotifier = fn;
  setRollbackNotifier(fn);
}

export async function runUpdateCheck(options: {
  fetchFn?: typeof fetch;
  actor?: string;
} = {}): Promise<RunUpdateCheckResponse> {
  const cfg = getBotConfig();
  const check = await checkLatestBaileysRelease({
    channel: cfg.baileysUpdateChannel,
    fetchFn: options.fetchFn,
  });
  const policy = evaluateUpdatePolicy({
    tier: check.updateTier,
    hasBreakingNotes: check.hasBreakingNotes,
    config: cfg,
  });
  const qualityGate = await runQualityPrecheck();
  const plan = buildBaileysUpdatePlan({ check, policy, qualityGate });

  const deploymentStatus: UpdateHistoryRecord['deploymentStatus'] = !check.updateAvailable
    ? 'CHECK_ONLY'
    : !qualityGate.passed
      ? 'FAILED'
      : policy.decision === 'OWNER_APPROVAL_REQUIRED'
        ? 'OWNER_APPROVAL_REQUIRED'
        : policy.decision === 'STAGING_AND_PR_REQUIRED'
          ? 'PR_REQUIRED'
          : policy.decision === 'AUTO_ELIGIBLE'
            ? 'STAGED'
            : 'CHECK_ONLY';

  const updateStatusLabel = check.fetchError
    ? 'CHECK_FAILED'
    : !check.updateAvailable
      ? 'UP_TO_DATE'
      : policy.requiresOwnerApproval
        ? 'APPROVAL_REQUIRED'
        : 'UPDATE_AVAILABLE';

  const state = updateSystemUpdateState({
    currentBaileysVersion: check.currentVersion,
    latestBaileysVersion: check.latestVersion,
    updateAvailable: check.updateAvailable,
    updateTier: check.updateTier,
    updateStatus: updateStatusLabel,
    lastUpdateCheck: check.checkedAt,
    lastFailureReason: check.fetchError || (!qualityGate.passed ? qualityGate.details.join('; ') : null),
  });

  const historyEntry = recordUpdateHistory({
    previousBaileysVersion: check.currentVersion,
    targetBaileysVersion: check.latestVersion || check.currentVersion,
    updateType: check.updateTier,
    changelog: check.changelogSummary || check.fetchError || policy.reason,
    testStatus: qualityGate.passed ? 'PASSED' : 'FAILED',
    deploymentStatus,
    finalResult: check.fetchError
      ? `Check gagal: ${check.fetchError}`
      : check.updateAvailable
        ? `${policy.reason} (${plan.actionSummary})`
        : 'Tidak ada update Baileys baru.',
  });

  if (check.updateAvailable && policy.requiresOwnerApproval && ownerNotifier) {
    await ownerNotifier(
      `🔔 *Info Update Baileys*\n` +
        `• Saat ini: ${check.currentVersion}\n` +
        `• Terbaru (${check.updateTier}): ${check.latestVersion}\n` +
        `• Status: ${policy.reason}\n` +
        `• Gate Kualitas: ${qualityGate.passed ? 'LULUS' : 'GAGAL'}`
    ).catch(() => {});
  }

  return { state, check, policy, qualityGate, plan, historyEntry };
}

export async function getUpdateCenterData(): Promise<{
  state: SystemUpdateState;
  history: UpdateHistoryRecord[];
  qualityGate: QualityGateReport;
}> {
  const [state, history, qualityGate] = await Promise.all([
    Promise.resolve(getSystemUpdateState()),
    Promise.resolve(listUpdateHistory(30)),
    runQualityPrecheck(),
  ]);
  return { state, history, qualityGate };
}

export async function triggerManualRollback(reason: string, actor = 'DASHBOARD'): Promise<{
  ok: boolean;
  message: string;
}> {
  const res = await executeSafeRollback({ reason, actor });
  return { ok: res.ok, message: res.message };
}

export function startScheduledUpdateChecks(): void {
  if (scheduledCheckTimer) return;
  const cfg = getBotConfig();
  if (!cfg.baileysAutoUpdateEnabled) return;

  const intervalMs = Math.max(1, cfg.baileysUpdateCheckIntervalHours) * 60 * 60 * 1000;
  scheduledCheckTimer = setInterval(() => {
    const latestCfg = getBotConfig();
    if (!latestCfg.baileysAutoUpdateEnabled) return;
    runUpdateCheck().catch((err) => {
      logger.warn({ err: sanitizeErrorMessage(err) }, 'Scheduled Baileys update check failed');
    });
  }, intervalMs);
  scheduledCheckTimer.unref();
}
