import { appConfig } from '../../server/config';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'music.youtube.com',
]);

export const youtubeProvider: PlatformProvider = {
  id: 'youtube',
  displayName: 'YouTube / Shorts',
  capability: 'METADATA_ONLY',
  supportedFeatures: ['Public oEmbed Metadata'],
  notes: 'Hanya membaca metadata publik (judul & channel). Pengunduhan video langsung belum didukung.',
  matches(url: URL): boolean {
    return YOUTUBE_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    let title: string | undefined;
    let author: string | undefined;
    let thumbnailUrl: string | undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(8000, appConfig.downloadTimeoutMs));
    try {
      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url.toString())}&format=json`;
      const res = await fetch(oembedUrl, {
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
      // Metadata check is best-effort
    } finally {
      clearTimeout(timer);
    }

    return {
      ok: false,
      provider: 'youtube',
      capability: 'METADATA_ONLY',
      metadata: title || author ? { title, author, thumbnailUrl } : undefined,
      reason:
        'Maaf, sumber link ini belum mendukung pengambilan video secara langsung. Kamu bisa mengirimkan file video aslinya melalui WhatsApp.',
    };
  },
};
