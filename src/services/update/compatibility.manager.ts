import {
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  type WAVersion,
} from '@whiskeysockets/baileys';
import { getDb } from '../../server/db/database';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { getSystemUpdateState, updateSystemUpdateState } from './update.logger';

export const BUNDLED_MAINTAINER_WA_VERSION: WAVersion = [2, 3000, 1027934701];

export type WaVersionResolutionSource =
  | 'fetchLatestWaWebVersion'
  | 'fetchLatestBaileysVersion'
  | 'last_known_working'
  | 'bundled_maintainer_default';

export interface ResolvedWaVersionInfo {
  version: WAVersion;
  versionString: string;
  source: WaVersionResolutionSource;
  fetchedAt: string;
  fallbackUsed: boolean;
  compatibilityStatus: 'COMPATIBLE' | 'FALLBACK_ACTIVE' | 'MISMATCH_DETECTED' | 'UPGRADE_RECOMMENDED';
  note: string;
}

export interface WaVersionFetchers {
  fetchWaWeb?: () => Promise<{ version: WAVersion; isLatest: boolean; error?: unknown }>;
  fetchBaileys?: () => Promise<{ version: WAVersion; isLatest: boolean; error?: unknown }>;
}

export function formatWaVersion(version: WAVersion): string {
  return version.join('.');
}

export function parseWaVersionString(raw: string | null | undefined): WAVersion | null {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split('.')
    .map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n <= 0)) {
    return null;
  }
  return [parts[0], parts[1], parts[2]];
}

export function detectProtocolMismatch(statusCode: number | undefined, reasonMsg: string | null | undefined): boolean {
  const msg = (reasonMsg || '').toLowerCase();
  if (statusCode === 405 || statusCode === 426) return true;
  if (
    msg.includes('client outdated') ||
    msg.includes('upgrade required') ||
    msg.includes('protocol mismatch') ||
    msg.includes('connection failure')
  ) {
    return true;
  }
  return false;
}

export async function resolveCompatibleWaVersion(
  fetchers: WaVersionFetchers = {}
): Promise<ResolvedWaVersionInfo> {
  const fetchedAt = new Date().toISOString();
  const state = getSystemUpdateState();
  const callWaWeb = fetchers.fetchWaWeb || (() => fetchLatestWaWebVersion());
  const callBaileys = fetchers.fetchBaileys || (() => fetchLatestBaileysVersion());

  // 1. Live verified WhatsApp Web revision via Baileys fetchLatestWaWebVersion
  try {
    const waWebRes = await callWaWeb();
    if (waWebRes.isLatest && Array.isArray(waWebRes.version) && waWebRes.version.length === 3) {
      const versionStr = formatWaVersion(waWebRes.version);
      updateSystemUpdateState({
        waWebVersion: versionStr,
        waWebSource: 'fetchLatestWaWebVersion',
        waWebFetchedAt: fetchedAt,
        compatibilityStatus: 'COMPATIBLE',
        compatibilityNote: 'Versi WhatsApp Web live berhasil diverifikasi.',
      });
      return {
        version: waWebRes.version,
        versionString: versionStr,
        source: 'fetchLatestWaWebVersion',
        fetchedAt,
        fallbackUsed: false,
        compatibilityStatus: 'COMPATIBLE',
        note: 'Versi WhatsApp Web live terverifikasi.',
      };
    }
  } catch (err) {
    logger.warn({ err: sanitizeErrorMessage(err) }, 'fetchLatestWaWebVersion failed; trying fetchLatestBaileysVersion');
  }

  // 2. Baileys repository version lookup
  try {
    const baileysRes = await callBaileys();
    if (baileysRes.isLatest && Array.isArray(baileysRes.version) && baileysRes.version.length === 3) {
      const versionStr = formatWaVersion(baileysRes.version);
      updateSystemUpdateState({
        waWebVersion: versionStr,
        waWebSource: 'fetchLatestBaileysVersion',
        waWebFetchedAt: fetchedAt,
        compatibilityStatus: 'FALLBACK_ACTIVE',
        compatibilityNote: 'Menggunakan versi WhatsApp Web dari upstream Baileys (fetchLatestWaWebVersion tidak tersedia).',
      });
      return {
        version: baileysRes.version,
        versionString: versionStr,
        source: 'fetchLatestBaileysVersion',
        fetchedAt,
        fallbackUsed: true,
        compatibilityStatus: 'FALLBACK_ACTIVE',
        note: 'Fallback ke versi upstream Baileys.',
      };
    }
  } catch (err) {
    logger.warn({ err: sanitizeErrorMessage(err) }, 'fetchLatestBaileysVersion failed; checking last known working version');
  }

  // 3. Last known working WA Web version stored in SQLite
  const lastWorking = parseWaVersionString(state.lastKnownWorkingWaVersion);
  if (lastWorking) {
    const versionStr = formatWaVersion(lastWorking);
    updateSystemUpdateState({
      waWebVersion: versionStr,
      waWebSource: 'last_known_working',
      waWebFetchedAt: fetchedAt,
      compatibilityStatus: 'FALLBACK_ACTIVE',
      compatibilityNote: 'Menggunakan versi WA Web terakhir yang terbukti berhasil terhubung.',
    });
    return {
      version: lastWorking,
      versionString: versionStr,
      source: 'last_known_working',
      fetchedAt,
      fallbackUsed: true,
      compatibilityStatus: 'FALLBACK_ACTIVE',
      note: 'Fallback ke last-known-working WA Web version.',
    };
  }

  // 4. Bundled maintainer safe default
  const bundledStr = formatWaVersion(BUNDLED_MAINTAINER_WA_VERSION);
  updateSystemUpdateState({
    waWebVersion: bundledStr,
    waWebSource: 'bundled_maintainer_default',
    waWebFetchedAt: fetchedAt,
    compatibilityStatus: 'FALLBACK_ACTIVE',
    compatibilityNote: 'Menggunakan versi WA Web bawaan maintainer.',
  });
  return {
    version: BUNDLED_MAINTAINER_WA_VERSION,
    versionString: bundledStr,
    source: 'bundled_maintainer_default',
    fetchedAt,
    fallbackUsed: true,
    compatibilityStatus: 'FALLBACK_ACTIVE',
    note: 'Fallback ke versi bawaan maintainer.',
  };
}

export function markWaVersionWorking(version: WAVersion | string | null | undefined): void {
  const versionStr = Array.isArray(version) ? formatWaVersion(version) : version || null;
  if (!versionStr) return;
  const now = new Date().toISOString();
  updateSystemUpdateState({
    waWebVersion: versionStr,
    lastKnownWorkingWaVersion: versionStr,
    lastKnownWorkingWaAt: now,
    compatibilityStatus: 'COMPATIBLE',
    compatibilityNote: 'Koneksi WhatsApp stabil dengan versi WA Web aktif.',
  });
}

export function recordProtocolMismatchEvent(reason: string): void {
  const now = new Date().toISOString();
  updateSystemUpdateState({
    compatibilityStatus: 'MISMATCH_DETECTED',
    compatibilityNote:
      `Kemungkinan mismatch protokol WhatsApp (${reason}). ` +
      'Jika perubahan protokol berasal dari WhatsApp Web, upgrade versi Baileys mungkin dibutuhkan secara manual/CI.',
    lastFailureReason: reason,
  });

  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO health_alerts (component, severity, message, resolved, notified_owner, created_at)
      VALUES ('compatibility', 'CRITICAL', ?, 0, 0, ?)
    `).run(`Protocol mismatch terdeteksi: ${reason}`, now);
  } catch {
    // Non-fatal
  }
}
