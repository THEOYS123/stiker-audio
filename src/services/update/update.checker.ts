import type { BaileysUpdateChannel, UpdateSemverTier } from '../../shared/types';
import { readCurrentPackageVersions } from './update.logger';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export interface BaileysCheckResult {
  checkedAt: string;
  channel: BaileysUpdateChannel;
  currentVersion: string;
  lockfileVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  updateTier: UpdateSemverTier;
  releaseTag: string | null;
  releaseUrl: string | null;
  changelogSummary: string | null;
  hasBreakingNotes: boolean;
  fetchError: string | null;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = raw.trim().replace(/^[v^~]/, '');
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] || null,
  };
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return aRaw.localeCompare(bRaw);
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  return 0;
}

export function classifySemverUpdate(currentRaw: string, targetRaw: string): UpdateSemverTier {
  if (compareSemver(targetRaw, currentRaw) <= 0) return 'NONE';
  const cur = parseSemver(currentRaw);
  const tgt = parseSemver(targetRaw);
  if (!cur || !tgt) return 'PATCH';
  if (tgt.major > cur.major) return 'MAJOR';
  if (tgt.minor > cur.minor) return 'MINOR';
  return 'PATCH';
}

export function detectBreakingNotes(text: string | null | undefined): boolean {
  if (!text) return false;
  return /\b(breaking[\s_-]?change|migration required|deprecated and removed|incompatible|major release|node\s*>=\s*2[46])\b/i.test(
    text
  );
}

export async function checkLatestBaileysRelease(options: {
  channel?: BaileysUpdateChannel;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<BaileysCheckResult> {
  const channel: BaileysUpdateChannel = options.channel === 'beta' ? 'beta' : 'stable';
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const versions = readCurrentPackageVersions();
  const checkedAt = new Date().toISOString();

  let latestVersion: string | null = null;
  let releaseTag: string | null = null;
  let releaseUrl: string | null = null;
  let changelogSummary: string | null = null;
  let fetchError: string | null = null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const npmRes = await fetchFn('https://registry.npmjs.org/@whiskeysockets/baileys', {
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        signal: controller.signal,
      });
      if (!npmRes.ok) {
        throw new Error(`npm registry HTTP ${npmRes.status}`);
      }
      const npmData = (await npmRes.json()) as {
        'dist-tags'?: Record<string, string>;
      };
      const tags = npmData['dist-tags'] || {};
      latestVersion =
        channel === 'beta' ? tags.beta || tags.next || tags.latest || null : tags.latest || null;
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    fetchError = err instanceof Error ? err.message : 'Gagal memeriksa npm registry';
  }

  // Fetch GitHub release notes best-effort
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const ghRes = await fetchFn('https://api.github.com/repos/WhiskeySockets/Baileys/releases/latest', {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'sticker-sound-bot-updater/1.2.5',
        },
        signal: controller.signal,
      });
      if (ghRes.ok) {
        const rel = (await ghRes.json()) as {
          tag_name?: string;
          html_url?: string;
          body?: string;
          name?: string;
        };
        releaseTag = rel.tag_name || null;
        releaseUrl = rel.html_url || null;
        const rawBody = (rel.body || rel.name || '').trim();
        changelogSummary = rawBody ? rawBody.slice(0, 600) : null;
        if (!latestVersion && releaseTag) {
          latestVersion = releaseTag.replace(/^v/i, '');
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Non-fatal if GitHub rate-limits
  }

  const tier = latestVersion ? classifySemverUpdate(versions.installedBaileys, latestVersion) : 'NONE';
  const updateAvailable = tier !== 'NONE';
  const hasBreakingNotes = detectBreakingNotes(changelogSummary);

  return {
    checkedAt,
    channel,
    currentVersion: versions.installedBaileys,
    lockfileVersion: versions.lockfileBaileys,
    latestVersion,
    updateAvailable,
    updateTier: tier,
    releaseTag,
    releaseUrl,
    changelogSummary,
    hasBreakingNotes,
    fetchError,
  };
}
