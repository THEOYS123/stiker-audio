import { appConfig } from '../../server/config';
import { getBotConfig } from '../../server/services/configService';
import { safeFetchBuffer } from '../../server/media/security';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

export function isTikTokHost(url: URL): boolean {
  return TIKTOK_HOSTS.has(url.hostname.toLowerCase());
}

export const tiktokProvider: PlatformProvider = {
  id: 'tiktok',
  displayName: 'TikTok Public',
  capability: 'SUPPORTED',
  supportedFeatures: ['Public Video Download', 'Embedded Audio Stream', 'OpenGraph Metadata'],
  notes: 'Mendukung video TikTok publik tanpa login atau watermark DRM.',
  matches(url: URL): boolean {
    return isTikTokHost(url);
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    const cfg = getBotConfig();
    const maxVideoBytes = (cfg.maxVideoSizeMb || appConfig.maxVideoSizeMb) * 1024 * 1024;
    const maxAudioBytes = (cfg.maxAudioSizeMb || appConfig.maxAudioSizeMb) * 1024 * 1024;

    // 1. Try TikWM public resolver
    const apiEndpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(url.toString())}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), appConfig.downloadTimeoutMs);

    try {
      const res = await fetch(apiEndpoint, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': `StickerSoundBot/${appConfig.appVersion}`,
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          code?: number;
          msg?: string;
          data?: { title?: string; author?: { nickname?: string }; play?: string; wmplay?: string; music?: string };
        };

        const videoUrl = data?.data?.play || data?.data?.wmplay;
        if (videoUrl) {
          const downloadedVideo = await safeFetchBuffer(videoUrl, {
            maxBytes: maxVideoBytes,
            allowedContentTypes: ['video/', 'application/octet-stream'],
          });

          let audioBuffer: Buffer | undefined;
          if (data?.data?.music) {
            try {
              const downloadedAudio = await safeFetchBuffer(data.data.music, {
                maxBytes: maxAudioBytes,
                allowedContentTypes: ['audio/', 'application/octet-stream'],
              });
              audioBuffer = downloadedAudio.buffer;
            } catch {
              // Audio inside video stream will be extracted by FFmpeg
            }
          }

          return {
            ok: true,
            provider: 'tiktok',
            capability: 'SUPPORTED',
            media: {
              provider: 'tiktok',
              mediaKind: 'video',
              title: data?.data?.title || 'TikTok Video',
              author: data?.data?.author?.nickname,
              videoBuffer: downloadedVideo.buffer,
              audioBuffer,
              sourceUrl: url.toString(),
              mimeType: downloadedVideo.contentType || 'video/mp4',
            },
          };
        }
      }
    } catch {
      // Fall through to public OpenGraph video fallback
    } finally {
      clearTimeout(timer);
    }

    // 2. Public OpenGraph fallback
    try {
      const pageFetch = await safeFetchBuffer(url.toString(), {
        maxBytes: 4 * 1024 * 1024,
        allowedContentTypes: ['text/html', 'application/xhtml+xml'],
      });
      const html = pageFetch.buffer.toString('utf8');
      const ogVideoMatch =
        html.match(/<meta[^>]+property=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::url|:secure_url)?["']/i);

      if (ogVideoMatch && ogVideoMatch[1]) {
        const mediaUrl = ogVideoMatch[1].replace(/&amp;/g, '&');
        const downloadedVideo = await safeFetchBuffer(mediaUrl, {
          maxBytes: maxVideoBytes,
          allowedContentTypes: ['video/', 'application/octet-stream'],
        });
        return {
          ok: true,
          provider: 'tiktok',
          capability: 'SUPPORTED',
          media: {
            provider: 'tiktok',
            mediaKind: 'video',
            title: 'TikTok Video',
            videoBuffer: downloadedVideo.buffer,
            sourceUrl: url.toString(),
            mimeType: downloadedVideo.contentType || 'video/mp4',
          },
        };
      }
    } catch (err) {
      return {
        ok: false,
        provider: 'tiktok',
        capability: 'SUPPORTED',
        reason: err instanceof Error ? err.message : 'Video TikTok tidak tersedia secara publik.',
      };
    }

    return {
      ok: false,
      provider: 'tiktok',
      capability: 'SUPPORTED',
      reason: 'Video TikTok tidak tersedia secara publik atau memerlukan login.',
    };
  },
};
