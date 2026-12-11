import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../../server/config';
import { getDb } from '../../server/db/database';
import { probeMediaCapabilities } from '../../server/media/mediaProcessor';
import { verifyNativeSoundStickerEngine } from '../soundSticker/soundSticker.compatibility';
import type { BotConfig, UpdateSemverTier } from '../../shared/types';

export type UpdatePolicyDecision =
  | 'NO_UPDATE'
  | 'CHECK_ONLY'
  | 'AUTO_ELIGIBLE'
  | 'STAGING_AND_PR_REQUIRED'
  | 'OWNER_APPROVAL_REQUIRED';

export interface PolicyEvaluationResult {
  decision: UpdatePolicyDecision;
  autoApplyAllowed: boolean;
  requiresOwnerApproval: boolean;
  requiresStagingGate: boolean;
  reason: string;
}

export interface QualityGateReport {
  passed: boolean;
  nodeVersion: string;
  nodeSupported: boolean;
  lockfilePresent: boolean;
  nativeSoundStickerOk: boolean;
  mediaEngineReady: boolean;
  databaseIntegrityOk: boolean;
  details: string[];
}

export function evaluateUpdatePolicy(params: {
  tier: UpdateSemverTier;
  hasBreakingNotes: boolean;
  config: BotConfig;
}): PolicyEvaluationResult {
  const { tier, hasBreakingNotes, config } = params;

  if (tier === 'NONE') {
    return {
      decision: 'NO_UPDATE',
      autoApplyAllowed: false,
      requiresOwnerApproval: false,
      requiresStagingGate: false,
      reason: 'Versi Baileys saat ini sudah terbaru.',
    };
  }

  if (!config.baileysAutoUpdateEnabled || config.baileysAutoUpdateMode === 'manual') {
    return {
      decision: 'CHECK_ONLY',
      autoApplyAllowed: false,
      requiresOwnerApproval: true,
      requiresStagingGate: config.baileysStagingRequired,
      reason: 'Auto-update disetel ke mode manual; perubahan harus disetujui Owner.',
    };
  }

  if (tier === 'MAJOR' || hasBreakingNotes) {
    return {
      decision: 'OWNER_APPROVAL_REQUIRED',
      autoApplyAllowed: false,
      requiresOwnerApproval: true,
      requiresStagingGate: true,
      reason:
        tier === 'MAJOR'
          ? 'Pembaruan MAJOR Baileys wajib persetujuan Owner dan review breaking changes.'
          : 'Release notes mengandung indikasi breaking change; wajib persetujuan Owner.',
    };
  }

  if (tier === 'MINOR') {
    if (config.baileysAutoUpdateMode === 'minor' && config.baileysAutoDeploy) {
      return {
        decision: 'STAGING_AND_PR_REQUIRED',
        autoApplyAllowed: false,
        requiresOwnerApproval: false,
        requiresStagingGate: true,
        reason: 'Pembaruan MINOR dijadwalkan melalui branch/PR CI + staging test sebelum deploy.',
      };
    }
    return {
      decision: 'STAGING_AND_PR_REQUIRED',
      autoApplyAllowed: false,
      requiresOwnerApproval: true,
      requiresStagingGate: true,
      reason: 'Mode update saat ini hanya mengizinkan PATCH otomatis; MINOR memerlukan PR & review.',
    };
  }

  // PATCH update
  return {
    decision: 'AUTO_ELIGIBLE',
    autoApplyAllowed: Boolean(config.baileysAutoDeploy),
    requiresOwnerApproval: false,
    requiresStagingGate: config.baileysStagingRequired,
    reason: 'Pembaruan PATCH memenuhi syarat untuk pengujian otomatis & deploy tervalidasi via CI/CD.',
  };
}

export async function runQualityPrecheck(): Promise<QualityGateReport> {
  const details: string[] = [];
  const nodeVersion = process.versions.node;
  const majorNode = Number.parseInt(nodeVersion.split('.')[0] || '0', 10);
  const nodeSupported = majorNode >= 20;
  if (!nodeSupported) details.push(`Node.js ${nodeVersion} < 20`);

  const lockfilePresent = fs.existsSync(path.resolve(process.cwd(), 'package-lock.json'));
  if (!lockfilePresent) details.push('package-lock.json tidak ditemukan');

  const nativeCheck = verifyNativeSoundStickerEngine();
  if (!nativeCheck.ok) details.push(`Native Sound Sticker check gagal: ${nativeCheck.errors.join('; ')}`);

  const mediaCaps = await probeMediaCapabilities();
  const mediaEngineReady = mediaCaps.ffmpegAvailable && mediaCaps.libopus && mediaCaps.sharpAvailable;
  if (!mediaEngineReady) details.push('FFmpeg / Opus / Sharp belum lengkap');

  let databaseIntegrityOk = false;
  try {
    const db = getDb();
    const row = db.prepare('PRAGMA quick_check(1)').get() as Record<string, string> | undefined;
    databaseIntegrityOk = row ? Object.values(row)[0] === 'ok' : false;
  } catch {
    databaseIntegrityOk = false;
  }
  if (!databaseIntegrityOk) details.push('SQLite integrity quick_check gagal');

  const authIntact = fs.existsSync(appConfig.authDir);
  if (!authIntact) details.push('Direktori auth tidak ditemukan');

  const passed =
    nodeSupported &&
    nativeCheck.ok &&
    mediaEngineReady &&
    databaseIntegrityOk &&
    authIntact;

  return {
    passed,
    nodeVersion,
    nodeSupported,
    lockfilePresent,
    nativeSoundStickerOk: nativeCheck.ok,
    mediaEngineReady,
    databaseIntegrityOk,
    details: details.length > 0 ? details : ['Semua validasi kualitas & kompatibilitas lulus.'],
  };
}
