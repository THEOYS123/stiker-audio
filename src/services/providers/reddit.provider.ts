import { appConfig } from '../../server/config';
import { getBotConfig } from '../../server/services/configService';
import { safeFetchBuffer } from '../../server/media/security';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const REDDIT_HOSTS = new Set([
  'reddit.com',
  'www.reddit.com',
  'old.reddit.com',
  'v.redd.it',
  'redd.it',
]);

export const redditProvider: PlatformProvider = {
  id: 'reddit',
  displayName: 'Reddit Public Media',
  capability: 'SUPPORTED',
  supportedFeatures: ['Public Post JSON Lookup', 'v.redd.it Video', 'Public Image Posts'],
  notes: 'Mendukung post Reddit publik tanpa login; konten privat/terbatas tidak di-bypass.',
  matches(url: URL): boolean {
    return REDDIT_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    const cfg = getBotConfig();
    const maxVideoBytes = (cfg.maxVideoSizeMb || appConfig.maxVideoSizeMb) * 1024 * 1024;
    const maxImageBytes = (cfg.maxImageSizeMb || appConfig.maxImageSizeMb) * 1024 * 1024;

    try {
      const cleanPath = url.pathname.replace(/\/+$/, '');
      const jsonUrl =
        url.hostname.toLowerCase() === 'v.redd.it'
          ? url.toString()
          : `${url.origin}${cleanPath}.json`;

      if (url.hostname.toLowerCase() !== 'v.redd.it') {
        const fetched = await safeFetchBuffer(jsonUrl, {
          maxBytes: 2 * 1024 * 1024,
          allowedContentTypes: ['application/json', 'text/plain'],
        });
        const parsed = JSON.parse(fetched.buffer.toString('utf8')) as Array<{
          data?: {
            children?: Array<{
              data?: {
                title?: string;
                author?: string;
                is_video?: boolean;
                url_overridden_by_dest?: string;
                secure_media?: { reddit_video?: { fallback_url?: string } };
              };
            }>;
          };
        }>;

        const post = parsed?.[0]?.data?.children?.[0]?.data;
        const videoUrl = post?.secure_media?.reddit_video?.fallback_url;
        if (videoUrl) {
          const mediaRes = await safeFetchBuffer(videoUrl.replace(/&amp;/g, '&'), {
            maxBytes: maxVideoBytes,
            allowedContentTypes: ['video/', 'application/octet-stream'],
          });
          return {
            ok: true,
            provider: 'reddit',
            capability: 'SUPPORTED',
            media: {
              provider: 'reddit',
              mediaKind: 'video',
              title: post?.title || 'Reddit Video',
              author: post?.author,
              videoBuffer: mediaRes.buffer,
              sourceUrl: url.toString(),
              mimeType: mediaRes.contentType || 'video/mp4',
            },
          };
        }

        const directDest = post?.url_overridden_by_dest;
        if (directDest && /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(directDest)) {
          const imgRes = await safeFetchBuffer(directDest, {
            maxBytes: maxImageBytes,
            allowedContentTypes: ['image/', 'application/octet-stream'],
          });
          return {
            ok: true,
            provider: 'reddit',
            capability: 'SUPPORTED',
            media: {
              provider: 'reddit',
              mediaKind: 'image',
              title: post?.title || 'Reddit Image',
              author: post?.author,
              imageBuffer: imgRes.buffer,
              sourceUrl: url.toString(),
              mimeType: imgRes.contentType || 'image/jpeg',
            },
          };
        }
      }
    } catch {
      // Fall through to honest failure message
    }

    return {
      ok: false,
      provider: 'reddit',
      capability: 'SUPPORTED',
      reason:
        'Media Reddit tidak tersedia secara publik atau membutuhkan autentikasi. Kirim file video/audio aslinya langsung via WhatsApp.',
    };
  },
};
