import {
  NON_DOWNLOADABLE_PROVIDER_MESSAGE,
  providerRegistry,
} from '../../services/providers/provider.registry';
import type { ResolvedVideoSource, VideoProvider } from './tiktokProviderTypes';

export type { ResolvedVideoSource, VideoProvider };

const TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

export function isTikTokUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return TIKTOK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0] : null;
}

class ModularMediaDownloaderBridge {
  isSupportedUrl(rawUrl: string): boolean {
    return providerRegistry.isDownloadCapableUrl(rawUrl);
  }

  isRecognizedUrl(rawUrl: string): boolean {
    return providerRegistry.isRecognizedPlatformUrl(rawUrl);
  }

  async downloadFromUrl(rawUrl: string): Promise<ResolvedVideoSource> {
    const outcome = await providerRegistry.resolveUrl(rawUrl);
    if (!outcome.ok || !outcome.media || !outcome.media.videoBuffer) {
      throw new Error(outcome.reason || NON_DOWNLOADABLE_PROVIDER_MESSAGE);
    }
    return {
      providerName: outcome.media.provider,
      title: outcome.media.title,
      videoBuffer: outcome.media.videoBuffer,
      audioBuffer: outcome.media.audioBuffer,
      sourceUrl: outcome.media.sourceUrl,
      mimeType: outcome.media.mimeType,
    };
  }
}

export const mediaDownloader = new ModularMediaDownloaderBridge();
