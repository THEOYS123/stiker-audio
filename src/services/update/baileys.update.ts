import type { BaileysCheckResult } from './update.checker';
import type { PolicyEvaluationResult, QualityGateReport } from './update.validator';

export interface BaileysUpdatePlan {
  canProceedAutomatedPr: boolean;
  actionSummary: string;
  targetVersion: string | null;
  tier: BaileysCheckResult['updateTier'];
  ciWorkflowFile: string;
  recommendedSteps: string[];
  honestLimitationNote: string;
}

export function buildBaileysUpdatePlan(params: {
  check: BaileysCheckResult;
  policy: PolicyEvaluationResult;
  qualityGate: QualityGateReport;
}): BaileysUpdatePlan {
  const { check, policy, qualityGate } = params;

  const canProceedAutomatedPr =
    check.updateAvailable &&
    qualityGate.passed &&
    (policy.decision === 'AUTO_ELIGIBLE' || policy.decision === 'STAGING_AND_PR_REQUIRED');

  const steps: string[] = [];
  if (!check.updateAvailable) {
    steps.push('Tidak ada tindakan — @whiskeysockets/baileys sudah berada di versi terbaru untuk channel ini.');
  } else if (policy.requiresOwnerApproval) {
    steps.push(`Tinjau changelog Baileys ${check.currentVersion} -> ${check.latestVersion}.`);
    steps.push('Jalankan uji kompatibilitas Native Sound Sticker Field 134 di cabang staging.');
    steps.push('Owner menyetujui PR pembaruan sebelum deploy ke Railway.');
  } else {
    steps.push(`GitHub Actions memverifikasi pembaruan ${check.updateTier} ke ${check.latestVersion}.`);
    steps.push('Jalankan npm ci, lint, build, dan seluruh suite npm test termasuk patch Baileys.');
    steps.push('Buat PR tervalidasi dan trigger deploy Railway hanya jika semua gate lulus.');
  }

  return {
    canProceedAutomatedPr,
    actionSummary: policy.reason,
    targetVersion: check.latestVersion,
    tier: check.updateTier,
    ciWorkflowFile: '.github/workflows/baileys-update-check.yml',
    recommendedSteps: steps,
    honestLimitationNote:
      'Aplikasi produksi tidak menjalankan `npm install @latest` secara langsung pada container berjalan. ' +
      'Pembaruan kode Baileys atau perubahan protokol WhatsApp besar tetap memerlukan pipeline CI/CD atau persetujuan Owner.',
  };
}
