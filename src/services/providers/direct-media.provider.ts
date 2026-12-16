import { appConfig } from '../../server/config';
import { getBotConfig } from '../../server/services/configService';
import { safeFetchBuffer } from '../../server/media/security';
import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv)(\?.*)?$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)(\?.*)?$/i;
const AUDIO_EXT_RE = /\.(mp3|ogg|opus|wav|m4a|aac)(\?.*)?$/i;

export const directMediaProvider: PlatformProvider = {
  id: 'direct-media',
  displayName: 'Direct Media URL',
  capability: 'SUPPORTED',
  supportedFeatures: [
    'Direct MP4/WebM/MOV',
    'Direct PNG/JPG/WebP',
    'Direct MP3/OGG/Opus/WAV Audio',
    'Magic-Byte & MIME Validation',
  ],
  notes: 'Mendukung tautan file video, gambar, atau audio publik secara langsung.',
  matches(url: URL): boolean {
    const target = `${url.pathname}${url.search}`;
    return VIDEO_EXT_RE.test(target) || IMAGE_EXT_RE.test(target) || AUDIO_EXT_RE.test(target);
  },
  async resolve(url: URL): Promise<ProviderResolveOutcome> {
    const cfg = getBotConfig();
    const target = `${url.pathname}${url.search}`;
    const isImage = IMAGE_EXT_RE.test(target);
    const isAudio = AUDIO_EXT_RE.test(target);
    const maxBytes = isImage
      ? (cfg.maxImageSizeMb || appConfig.maxImageSizeMb) * 1024 * 1024
      : isAudio
        ? (cfg.maxAudioSizeMb || appConfig.maxAudioSizeMb) * 1024 * 1024
        : (cfg.maxVideoSizeMb || appConfig.maxVideoSizeMb) * 1024 * 1024;

    const downloaded = await safeFetchBuffer(url.toString(), {
      maxBytes,
      allowedContentTypes: isImage
        ? ['image/', 'application/octet-stream']
        : isAudio
          ? ['audio/', 'application/ogg', 'application/octet-stream']
          : ['video/', 'application/octet-stream'],
    });

    const mime = (downloaded.contentType || '').toLowerCase();
    const detectedImage = mime.startsWith('image/') || (isImage && !mime.startsWith('video/') && !mime.startsWith('audio/'));
    const detectedAudio =
      !detectedImage && (mime.startsWith('audio/') || mime === 'application/ogg' || (isAudio && !mime.startsWith('video/')));

    return {
      ok: true,
      provider: 'direct-media',
      capability: 'SUPPORTED',
      media: {
        provider: 'direct-media',
        mediaKind: detectedImage ? 'image' : detectedAudio ? 'audio' : 'video',
        title: detectedImage ? 'Direct Image' : detectedAudio ? 'Direct Audio' : 'Direct Video',
        videoBuffer: !detectedImage && !detectedAudio ? downloaded.buffer : undefined,
        imageBuffer: detectedImage ? downloaded.buffer : undefined,
        audioBuffer: detectedAudio ? downloaded.buffer : undefined,
        sourceUrl: url.toString(),
        mimeType:
          downloaded.contentType ||
          (detectedImage ? 'image/png' : detectedAudio ? 'audio/mpeg' : 'video/mp4'),
      },
    };
  },
};

