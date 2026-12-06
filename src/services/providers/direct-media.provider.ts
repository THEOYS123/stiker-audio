import { appConfig } from '../../server/config';
import { getBotConfig } from '../../server/services/configService';
import { safeFetchBuffer } from '../../server/media/security';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv)(\?.*)?$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)(\?.*)?$/i;

export const directMediaProvider: PlatformProvider = {
  id: 'direct-media',
  displayName: 'Direct Media URL',
  capability: 'SUPPORTED',
  supportedFeatures: ['Direct MP4/WebM/MOV', 'Direct PNG/JPG/WebP', 'Magic-Byte & MIME Validation'],
  notes: 'Mendukung tautan file video atau gambar publik secara langsung.',
  matches(url: URL): boolean {
    const target = `${url.pathname}${url.search}`;
    return VIDEO_EXT_RE.test(target) || IMAGE_EXT_RE.test(target);
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    const cfg = getBotConfig();
    const isImage = IMAGE_EXT_RE.test(`${url.pathname}${url.search}`);
    const maxBytes = isImage
      ? (cfg.maxImageSizeMb || appConfig.maxImageSizeMb) * 1024 * 1024
      : (cfg.maxVideoSizeMb || appConfig.maxVideoSizeMb) * 1024 * 1024;

    const downloaded = await safeFetchBuffer(url.toString(), {
      maxBytes,
      allowedContentTypes: isImage
        ? ['image/', 'application/octet-stream']
        : ['video/', 'application/octet-stream'],
    });

    const mime = (downloaded.contentType || '').toLowerCase();
    const detectedImage = mime.startsWith('image/') || (isImage && !mime.startsWith('video/'));

    return {
      ok: true,
      provider: 'direct-media',
      capability: 'SUPPORTED',
      media: {
        provider: 'direct-media',
        mediaKind: detectedImage ? 'image' : 'video',
        title: detectedImage ? 'Direct Image' : 'Direct Video',
        videoBuffer: detectedImage ? undefined : downloaded.buffer,
        imageBuffer: detectedImage ? downloaded.buffer : undefined,
        sourceUrl: url.toString(),
        mimeType: downloaded.contentType || (detectedImage ? 'image/png' : 'video/mp4'),
      },
    };
  },
};
