import { appConfig } from '../../server/config';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';
import { NON_DOWNLOADABLE_PROVIDER_MESSAGE } from './instagram.provider';

const TWITTER_HOSTS = new Set(['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com']);

export const twitterProvider: PlatformProvider = {
  id: 'twitter',
  displayName: 'X / Twitter',
  capability: 'METADATA_ONLY',
  supportedFeatures: ['Public oEmbed Metadata'],
  notes: 'Membaca metadata publik via publish.twitter.com oEmbed. Unduhan video X/Twitter memerlukan API resmi berbayar.',
  matches(url: URL): boolean {
    return TWITTER_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    let author: string | undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(7000, appConfig.downloadTimeoutMs));
    try {
      const res = await fetch(`https://publish.twitter.com/oembed?url=${encodeURIComponent(url.toString())}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': `StickerSoundBot/${appConfig.appVersion}` },
      });
      if (res.ok) {
        const json = (await res.json()) as { author_name?: string };
        author = json.author_name;
      }
    } catch {
      // Best-effort metadata only
    } finally {
      clearTimeout(timer);
    }

    return {
      ok: false,
      provider: 'twitter',
      capability: 'METADATA_ONLY',
      metadata: author ? { author } : undefined,
      reason: NON_DOWNLOADABLE_PROVIDER_MESSAGE,
    };
  },
};
