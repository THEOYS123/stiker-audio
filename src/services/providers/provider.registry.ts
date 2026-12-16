import { getDb } from '../../server/db/database';
import { logger, sanitizeErrorMessage } from '../../server/logger';
import { assertSafePublicUrl } from '../../server/media/security';
import type { PlatformProviderId, ProviderCapability, ProviderStatusRecord } from '../../shared/types';
import { directMediaProvider } from './direct-media.provider';
import { facebookProvider } from './facebook.provider';
import { genericProvider } from './generic.provider';
import { instagramProvider, NON_DOWNLOADABLE_PROVIDER_MESSAGE } from './instagram.provider';
import { pinterestProvider } from './pinterest.provider';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';
import { redditProvider } from './reddit.provider';
import { tiktokProvider } from './tiktok.provider';
import { twitterProvider } from './twitter.provider';
import { youtubeProvider } from './youtube.provider';

const ALL_PROVIDERS: PlatformProvider[] = [
  tiktokProvider,
  directMediaProvider,
  youtubeProvider,
  instagramProvider,
  facebookProvider,
  twitterProvider,
  pinterestProvider,
  redditProvider,
  genericProvider,
];

function mapProviderRow(r: Record<string, unknown>): ProviderStatusRecord {
  let features: string[] = [];
  try {
    const parsed = JSON.parse(String(r.supported_features || '[]'));
    if (Array.isArray(parsed)) features = parsed.map(String);
  } catch {
    features = [];
  }
  return {
    provider: r.provider as PlatformProviderId,
    displayName: String(r.display_name),
    capability: r.capability as ProviderCapability,
    enabled: Boolean(r.enabled),
    supportedFeatures: features,
    notes: String(r.notes || ''),
    lastChecked: r.last_checked ? String(r.last_checked) : null,
    lastSuccess: r.last_success ? String(r.last_success) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    successCount: Number(r.success_count) || 0,
    errorCount: Number(r.error_count) || 0,
  };
}

export class ProviderRegistry {
  private providers: PlatformProvider[] = [...ALL_PROVIDERS];
  private seeded = false;

  ensureSeeded(): void {
    if (this.seeded) return;
    const db = getDb();
    const stmt = db.prepare(`
      INSERT INTO provider_status (
        provider, display_name, capability, enabled, supported_features, notes
      ) VALUES (?, ?, ?, 1, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        display_name = excluded.display_name,
        capability = excluded.capability,
        supported_features = excluded.supported_features,
        notes = excluded.notes
    `);
    const tx = db.transaction(() => {
      for (const p of this.providers) {
        stmt.run(p.id, p.displayName, p.capability, JSON.stringify(p.supportedFeatures), p.notes);
      }
    });
    tx();
    this.seeded = true;
  }

  listProviderStatuses(): ProviderStatusRecord[] {
    this.ensureSeeded();
    const db = getDb();
    const rows = db.prepare('SELECT * FROM provider_status ORDER BY provider ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map(mapProviderRow);
  }

  getProviderStatus(id: PlatformProviderId): ProviderStatusRecord | null {
    this.ensureSeeded();
    const db = getDb();
    const row = db.prepare('SELECT * FROM provider_status WHERE provider = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapProviderRow(row) : null;
  }

  setProviderEnabled(id: PlatformProviderId, enabled: boolean): ProviderStatusRecord | null {
    this.ensureSeeded();
    const db = getDb();
    const res = db.prepare('UPDATE provider_status SET enabled = ? WHERE provider = ?').run(enabled ? 1 : 0, id);
    if (res.changes === 0) return null;
    return this.getProviderStatus(id);
  }

  detectProviderForUrl(rawUrl: string): PlatformProvider | null {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return this.providers.find((p) => p.matches(parsed)) || null;
    } catch {
      return null;
    }
  }

  isRecognizedPlatformUrl(rawUrl: string): boolean {
    return Boolean(this.detectProviderForUrl(rawUrl));
  }

  isDownloadCapableUrl(rawUrl: string): boolean {
    const provider = this.detectProviderForUrl(rawUrl);
    if (!provider) return false;
    return provider.capability === 'SUPPORTED' || provider.capability === 'SUPPORTED_WITH_AUTH';
  }

  private recordCheckResult(providerId: PlatformProviderId, ok: boolean, errorText?: string | null): void {
    this.ensureSeeded();
    const db = getDb();
    const now = new Date().toISOString();
    if (ok) {
      db.prepare(
        'UPDATE provider_status SET last_checked = ?, last_success = ?, success_count = success_count + 1 WHERE provider = ?'
      ).run(now, now, providerId);
    } else {
      db.prepare(
        'UPDATE provider_status SET last_checked = ?, last_error = ?, error_count = error_count + 1 WHERE provider = ?'
      ).run(now, (errorText || 'Gagal memproses').slice(0, 300), providerId);
    }
  }

  async resolveUrl(rawUrl: string): Promise<ProviderResolveOutcome> {
    this.ensureSeeded();
    const safeUrl = await assertSafePublicUrl(rawUrl);
    const provider = this.providers.find((p) => p.matches(safeUrl));

    if (!provider) {
      return {
        ok: false,
        provider: 'direct-media',
        capability: 'UNSUPPORTED',
        reason: NON_DOWNLOADABLE_PROVIDER_MESSAGE,
      };
    }

    const status = this.getProviderStatus(provider.id);
    if (status && !status.enabled) {
      return {
        ok: false,
        provider: provider.id,
        capability: provider.capability,
        reason: `Provider ${provider.displayName} sedang dinonaktifkan oleh administrator.`,
      };
    }

    try {
      logger.info({ provider: provider.id, host: safeUrl.hostname }, 'Resolving URL via modular provider');
      const outcome = await provider.resolve(safeUrl);
      this.recordCheckResult(provider.id, outcome.ok, outcome.ok ? null : outcome.reason);
      return outcome;
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      this.recordCheckResult(provider.id, false, msg);
      return {
        ok: false,
        provider: provider.id,
        capability: provider.capability,
        reason: msg,
      };
    }
  }
}

export const providerRegistry = new ProviderRegistry();
export { NON_DOWNLOADABLE_PROVIDER_MESSAGE };
