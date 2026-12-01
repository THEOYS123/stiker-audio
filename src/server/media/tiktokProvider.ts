import { appConfig } from '../config';
import { logger, sanitizeErrorMessage } from '../logger';
import { assertSafePublicUrl, safeFetchBuffer } from './security';

export interface ResolvedVideoSource {
  providerName: string;
  title: string;
  videoBuffer: Buffer;
  audioBuffer?: Buffer;
  sourceUrl: string;
  mimeType: string;
}

export interface VideoProvider {
  name: string;
  supports(url: URL): boolean;
  resolve(url: URL): Promise<ResolvedVideoSource>;
}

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

/**
 * Provider 1: Public TikTok resolver using public TikWM API (no login/DRM bypass).
 */
class TikWmPublicProvider implements VideoProvider {
  name = 'tikwm-public';

  supports(url: URL): boolean {
    return TIKTOK_HOSTS.has(url.hostname.toLowerCase());
  }

  async resolve(url: URL): Promise<ResolvedVideoSource> {
    const apiEndpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(url.toString())}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), appConfig.downloadTimeoutMs);

    try {
      const res = await fetch(apiEndpoint, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'StickerSoundBot/1.0',
        },
      });
      if (!res.ok) {
        throw new Error(`TikTok resolver HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        code?: number;
        msg?: string;
        data?: { title?: string; play?: string; wmplay?: string; music?: string };
      };

      const videoUrl = data?.data?.play || data?.data?.wmplay;
      if (!videoUrl) {
        throw new Error(data?.msg || 'Video TikTok tidak tersedia secara publik.');
      }

      const maxVideoBytes = appConfig.maxVideoSizeMb * 1024 * 1024;
      const downloadedVideo = await safeFetchBuffer(videoUrl, {
        maxBytes: maxVideoBytes,
        allowedContentTypes: ['video/', 'application/octet-stream'],
      });

      let audioBuffer: Buffer | undefined;
      if (data?.data?.music) {
        try {
          const downloadedAudio = await safeFetchBuffer(data.data.music, {
            maxBytes: appConfig.maxAudioSizeMb * 1024 * 1024,
            allowedContentTypes: ['audio/', 'application/octet-stream'],
          });
          audioBuffer = downloadedAudio.buffer;
        } catch {
          // Audio inside video stream will still be extracted by FFmpeg
        }
      }

      return {
        providerName: this.name,
        title: data?.data?.title || 'TikTok Video',
        videoBuffer: downloadedVideo.buffer,
        audioBuffer,
        sourceUrl: url.toString(),
        mimeType: downloadedVideo.contentType || 'video/mp4',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Provider 2: Public OpenGraph / HTML meta video extractor for public TikTok / video pages.
 */
class OpenGraphPublicVideoProvider implements VideoProvider {
  name = 'opengraph-public';

  supports(url: URL): boolean {
    return TIKTOK_HOSTS.has(url.hostname.toLowerCase());
  }

  async resolve(url: URL): Promise<ResolvedVideoSource> {
    const pageFetch = await safeFetchBuffer(url.toString(), {
      maxBytes: 4 * 1024 * 1024,
      allowedContentTypes: ['text/html', 'application/xhtml+xml'],
    });
    const html = pageFetch.buffer.toString('utf8');
    const ogVideoMatch =
      html.match(/<meta[^>]+property=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::url|:secure_url)?["']/i);

    if (!ogVideoMatch || !ogVideoMatch[1]) {
      throw new Error('Video publik tidak ditemukan di halaman tersebut.');
    }

    const mediaUrl = ogVideoMatch[1].replace(/&amp;/g, '&');
    const downloadedVideo = await safeFetchBuffer(mediaUrl, {
      maxBytes: appConfig.maxVideoSizeMb * 1024 * 1024,
      allowedContentTypes: ['video/', 'application/octet-stream'],
    });

    return {
      providerName: this.name,
      title: 'Public Video',
      videoBuffer: downloadedVideo.buffer,
      sourceUrl: url.toString(),
      mimeType: downloadedVideo.contentType || 'video/mp4',
    };
  }
}

/**
 * Provider 3: Direct public MP4/WebM/MOV URLs.
 */
class DirectVideoUrlProvider implements VideoProvider {
  name = 'direct-video';

  supports(url: URL): boolean {
    const pathname = url.pathname.toLowerCase();
    return /\.(mp4|mov|webm|mkv)(\?.*)?$/.test(pathname);
  }

  async resolve(url: URL): Promise<ResolvedVideoSource> {
    const downloadedVideo = await safeFetchBuffer(url.toString(), {
      maxBytes: appConfig.maxVideoSizeMb * 1024 * 1024,
      allowedContentTypes: ['video/', 'application/octet-stream'],
    });

    return {
      providerName: this.name,
      title: 'Direct Video',
      videoBuffer: downloadedVideo.buffer,
      sourceUrl: url.toString(),
      mimeType: downloadedVideo.contentType || 'video/mp4',
    };
  }
}

export class ModularMediaDownloader {
  private providers: VideoProvider[] = [
    new TikWmPublicProvider(),
    new OpenGraphPublicVideoProvider(),
    new DirectVideoUrlProvider(),
  ];

  registerProvider(provider: VideoProvider): void {
    this.providers.unshift(provider);
  }

  isSupportedUrl(rawUrl: string): boolean {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      return this.providers.some((p) => p.supports(parsed));
    } catch {
      return false;
    }
  }

  async downloadFromUrl(rawUrl: string): Promise<ResolvedVideoSource> {
    const safeUrl = await assertSafePublicUrl(rawUrl);
    const matching = this.providers.filter((p) => p.supports(safeUrl));
    if (matching.length === 0) {
      throw new Error('URL video tidak didukung. Kirim link TikTok publik atau link video MP4/WebM langsung.');
    }

    const errors: string[] = [];
    for (const provider of matching) {
      try {
        logger.info({ provider: provider.name, host: safeUrl.hostname }, 'Attempting modular video resolve');
        return await provider.resolve(safeUrl);
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        errors.push(`${provider.name}: ${msg}`);
        logger.warn({ provider: provider.name, err: msg }, 'Video provider failed, trying next');
      }
    }

    throw new Error(`Video tidak dapat diunduh secara publik. (${errors[0] || 'Provider gagal'})`);
  }
}

export const mediaDownloader = new ModularMediaDownloader();
