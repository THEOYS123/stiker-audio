import { appConfig } from '../../server/config';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';
import { NON_DOWNLOADABLE_PROVIDER_MESSAGE } from './instagram.provider';

const PINTEREST_HOSTS = new Set(['pinterest.com', 'www.pinterest.com', 'id.pinterest.com', 'pin.it']);

export const pinterestProvider: PlatformProvider = {
  id: 'pinterest',
  displayName: 'Pinterest',
  capability: 'METADATA_ONLY',
  supportedFeatures: ['Public oEmbed Metadata'],
  notes: 'Hanya membaca metadata publik Pinterest. Pengunduhan video langsung belum diaktifkan.',
  matches(url: URL): boolean {
    return PINTEREST_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    let title: string | undefined;
    let author: string | undefined;
    let thumbnailUrl: string | undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(7000, appConfig.downloadTimeoutMs));
    try {
      const res = await fetch(`https://www.pinterest.com/oembed.json?url=${encodeURIComponent(url.toString())}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': `StickerSoundBot/${appConfig.appVersion}` },
      });
      if (res.ok) {
        const json = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
        title = json.title;
        author = json.author_name;
        thumbnailUrl = json.thumbnail_url;
      }
    } catch {
      // Best-effort metadata
    } finally {
      clearTimeout(timer);
    }

    return {
      ok: false,
      provider: 'pinterest',
      capability: 'METADATA_ONLY',
      metadata: title || author ? { title, author, thumbnailUrl } : undefined,
      reason: NON_DOWNLOADABLE_PROVIDER_MESSAGE,
    };
  },
};
