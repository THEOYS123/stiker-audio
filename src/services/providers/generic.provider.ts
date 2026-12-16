import { appConfig } from '../../server/config';
import { getBotConfig } from '../../server/services/configService';
import { safeFetchBuffer } from '../../server/media/security';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

function extractMetaTag(html: string, propertyNames: string[]): string | null {
  for (const prop of propertyNames) {
    const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reA = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'i');
    const reB = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, 'i');
    const match = html.match(reA) || html.match(reB);
    if (match && match[1]) {
      return match[1].replace(/&amp;/g, '&').trim();
    }
  }
  return null;
}

function extractMediaTagSrc(html: string, tagName: 'video' | 'audio'): string | null {
  const tagRe = new RegExp(`<${tagName}[^>]+src=["']([^"']+)["']`, 'i');
  const tagMatch = html.match(tagRe);
  if (tagMatch?.[1]) return tagMatch[1].replace(/&amp;/g, '&').trim();

  const sourceRe = new RegExp(
    `<${tagName}[\\s\\S]{0,400}?<source[^>]+src=["']([^"']+)["']`,
    'i'
  );
  const srcMatch = html.match(sourceRe);
  if (srcMatch?.[1]) return srcMatch[1].replace(/&amp;/g, '&').trim();
  return null;
}

export const genericProvider: PlatformProvider = {
  id: 'generic',
  displayName: 'Generic Public Page Media',
  capability: 'SUPPORTED',
  supportedFeatures: ['OpenGraph Media', 'HTML5 Video/Audio Tag Extraction', 'Honest Restriction Notice'],
  notes: 'Mengekstrak media publik dari meta OpenGraph atau tag video/audio tanpa melewati login atau DRM.',
  matches(url: URL): boolean {
    return url.protocol === 'http:' || url.protocol === 'https:';
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    const cfg = getBotConfig();
    const maxVideoBytes = (cfg.maxVideoSizeMb || appConfig.maxVideoSizeMb) * 1024 * 1024;
    const maxAudioBytes = (cfg.maxAudioSizeMb || appConfig.maxAudioSizeMb) * 1024 * 1024;
    const maxImageBytes = (cfg.maxImageSizeMb || appConfig.maxImageSizeMb) * 1024 * 1024;

    try {
      const page = await safeFetchBuffer(url.toString(), {
        maxBytes: 4 * 1024 * 1024,
        allowedContentTypes: [
          'text/html',
          'application/xhtml+xml',
          'video/',
          'audio/',
          'application/ogg',
          'image/',
        ],
      });

      const ct = (page.contentType || '').toLowerCase();
      if (ct.startsWith('video/')) {
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'video',
            title: 'Public Video',
            videoBuffer: page.buffer,
            sourceUrl: page.finalUrl,
            mimeType: ct,
          },
        };
      }
      if (ct.startsWith('audio/') || ct === 'application/ogg') {
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'audio',
            title: 'Public Audio',
            audioBuffer: page.buffer,
            sourceUrl: page.finalUrl,
            mimeType: ct,
          },
        };
      }
      if (ct.startsWith('image/')) {
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'image',
            title: 'Public Image',
            imageBuffer: page.buffer,
            sourceUrl: page.finalUrl,
            mimeType: ct,
          },
        };
      }

      const html = page.buffer.toString('utf8');
      const title = extractMetaTag(html, ['og:title', 'twitter:title']) || 'Web Media';

      const videoCandidate =
        extractMetaTag(html, ['og:video:secure_url', 'og:video:url', 'og:video']) ||
        extractMediaTagSrc(html, 'video');
      if (videoCandidate) {
        const resolvedVideoUrl = new URL(videoCandidate, page.finalUrl).toString();
        const downloaded = await safeFetchBuffer(resolvedVideoUrl, {
          maxBytes: maxVideoBytes,
          allowedContentTypes: ['video/', 'application/octet-stream'],
        });
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'video',
            title,
            videoBuffer: downloaded.buffer,
            sourceUrl: url.toString(),
            mimeType: downloaded.contentType || 'video/mp4',
          },
        };
      }

      const audioCandidate =
        extractMetaTag(html, ['og:audio:secure_url', 'og:audio:url', 'og:audio']) ||
        extractMediaTagSrc(html, 'audio');
      if (audioCandidate) {
        const resolvedAudioUrl = new URL(audioCandidate, page.finalUrl).toString();
        const downloaded = await safeFetchBuffer(resolvedAudioUrl, {
          maxBytes: maxAudioBytes,
          allowedContentTypes: ['audio/', 'application/ogg', 'application/octet-stream'],
        });
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'audio',
            title,
            audioBuffer: downloaded.buffer,
            sourceUrl: url.toString(),
            mimeType: downloaded.contentType || 'audio/mpeg',
          },
        };
      }

      const imageCandidate = extractMetaTag(html, ['og:image:secure_url', 'og:image', 'twitter:image']);
      if (imageCandidate) {
        const resolvedImageUrl = new URL(imageCandidate, page.finalUrl).toString();
        const downloaded = await safeFetchBuffer(resolvedImageUrl, {
          maxBytes: maxImageBytes,
          allowedContentTypes: ['image/', 'application/octet-stream'],
        });
        return {
          ok: true,
          provider: 'generic',
          capability: 'SUPPORTED',
          media: {
            provider: 'generic',
            mediaKind: 'image',
            title,
            imageBuffer: downloaded.buffer,
            sourceUrl: url.toString(),
            mimeType: downloaded.contentType || 'image/jpeg',
          },
        };
      }

      return {
        ok: false,
        provider: 'generic',
        capability: 'SUPPORTED',
        metadata: { title },
        reason:
          'Link halaman ini tidak menyediakan stream video/audio publik atau dilindungi pembatasan akses. Kirim file medianya langsung lewat WhatsApp ya.',
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'generic',
        capability: 'SUPPORTED',
        reason:
          err instanceof Error
            ? `Media dari link ini tidak dapat diambil (${err.message}). Kirim file medianya langsung via WhatsApp.`
            : 'Media dari link ini tidak dapat diakses secara publik.',
      };
    }
  },
};
