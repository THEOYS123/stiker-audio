import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { appConfig } from '../config';
import { resolveConfinedTempPath } from './security';
import type { MediaCapabilities } from '../../shared/types';

const execFileAsync = promisify(execFile);

export interface ProcessedImageResult {
  webpBuffer: Buffer;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface ProcessedVideoResult {
  webpBuffer: Buffer;
  width: number;
  height: number;
  durationSeconds: number;
  sizeBytes: number;
  hasOriginalAudio: boolean;
}

export interface ProcessedAudioResult {
  opusBuffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  durationSeconds: number;
  sizeBytes: number;
  codec: 'opus';
}

export async function probeMediaCapabilities(): Promise<MediaCapabilities> {
  let ffmpegAvailable = false;
  let ffmpegVersion: string | null = null;
  let libwebpAnim = false;
  let libopus = false;
  const sharpAvailable = typeof sharp === 'function';

  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    ffmpegAvailable = true;
    const match = stdout.match(/ffmpeg version\s+([^\s]+)/i);
    ffmpegVersion = match ? match[1] : 'unknown';

    const codecsRes = await execFileAsync('ffmpeg', ['-codecs'], { timeout: 5000 });
    libwebpAnim = codecsRes.stdout.includes('libwebp_anim');
    libopus = codecsRes.stdout.includes('libopus');
  } catch {
    ffmpegAvailable = false;
  }

  return {
    ffmpegAvailable,
    ffmpegVersion,
    libwebpAnim,
    libopus,
    sharpAvailable,
  };
}

/**
 * Injects WhatsApp Sticker EXIF metadata chunk into a valid RIFF/WEBP buffer.
 */
export function attachStickerExif(
  webpBuffer: Buffer,
  packName = 'STICKER SOUND BOT',
  publisher = 'WhatsApp Sticker Maker'
): Buffer {
  if (
    webpBuffer.length < 12 ||
    webpBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    webpBuffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return webpBuffer;
  }

  const jsonMeta = JSON.stringify({
    'sticker-pack-id': 'com.stickersoundbot.pack',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    emojis: ['🎵', '✨'],
  });

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuf = Buffer.from(jsonMeta, 'utf8');
  exifAttr.writeUInt32LE(jsonBuf.length, 14);
  const exifPayload = Buffer.concat([exifAttr, jsonBuf]);

  const needsPad = exifPayload.length % 2 === 1;
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write('EXIF', 0, 4, 'ascii');
  chunkHeader.writeUInt32LE(exifPayload.length, 4);

  // Strip any existing EXIF chunk to avoid duplicates
  const chunks: Buffer[] = [webpBuffer.subarray(12)];
  const body = Buffer.concat(chunks);
  let offset = 0;
  const filteredParts: Buffer[] = [];
  while (offset + 8 <= body.length) {
    const fourCC = body.toString('ascii', offset, offset + 4);
    const chunkSize = body.readUInt32LE(offset + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = offset + 8 + paddedSize;
    if (nextOffset > body.length) {
      filteredParts.push(body.subarray(offset));
      break;
    }
    if (fourCC !== 'EXIF') {
      filteredParts.push(body.subarray(offset, nextOffset));
    }
    offset = nextOffset;
  }

  const newChunks = Buffer.concat([
    ...filteredParts,
    chunkHeader,
    exifPayload,
    needsPad ? Buffer.from([0x00]) : Buffer.alloc(0),
  ]);

  const riffHeader = Buffer.alloc(12);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(4 + newChunks.length, 4);
  riffHeader.write('WEBP', 8, 4, 'ascii');

  return Buffer.concat([riffHeader, newChunks]);
}

export async function imageToWebpSticker(
  inputBuffer: Buffer,
  options: { packName?: string; publisher?: string; maxBytes?: number } = {}
): Promise<ProcessedImageResult> {
  const maxBytes = options.maxBytes ?? 180 * 1024;
  const qualities = [85, 72, 58, 42];

  let finalBuffer: Buffer | null = null;
  for (const quality of qualities) {
    const candidate = await sharp(inputBuffer, { failOn: 'error' })
      .rotate()
      .resize(512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality, alphaQuality: 90, effort: 4 })
      .toBuffer();

    finalBuffer = attachStickerExif(candidate, options.packName, options.publisher);
    if (finalBuffer.length <= maxBytes) break;
  }

  if (!finalBuffer) {
    throw new Error('Gagal mengonversi gambar menjadi stiker WebP.');
  }

  return {
    webpBuffer: finalBuffer,
    width: 512,
    height: 512,
    sizeBytes: finalBuffer.length,
  };
}

export async function imageToAnimatedWebp(
  inputBuffer: Buffer,
  options: { durationSeconds?: number; packName?: string; publisher?: string } = {}
): Promise<ProcessedImageResult> {
  const duration = Math.min(5, Math.max(1, options.durationSeconds ?? 2));
  const runId = crypto.randomBytes(6).toString('hex');
  const pngPath = resolveConfinedTempPath(`img_anim_in_${runId}.png`);
  const outPath = resolveConfinedTempPath(`img_anim_out_${runId}.webp`);

  try {
    const normalizedPng = await sharp(inputBuffer, { failOn: 'error' })
      .rotate()
      .resize(512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();

    fs.writeFileSync(pngPath, normalizedPng);

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-loop',
        '1',
        '-i',
        pngPath,
        '-t',
        String(duration),
        '-vf',
        'fps=2,format=rgba',
        '-vcodec',
        'libwebp',
        '-lossless',
        '0',
        '-q:v',
        '75',
        '-loop',
        '0',
        '-an',
        outPath,
      ],
      { timeout: 15_000 }
    );

    const raw = fs.readFileSync(outPath);
    const webpBuffer = attachStickerExif(raw, options.packName, options.publisher);
    return {
      webpBuffer,
      width: 512,
      height: 512,
      sizeBytes: webpBuffer.length,
    };
  } finally {
    safeUnlink(pngPath);
    safeUnlink(outPath);
  }
}

export async function probeMediaStream(filePath: string): Promise<{
  durationSeconds: number;
  hasVideo: boolean;
  hasAudio: boolean;
  audioCodec: string | null;
  videoCodec: string | null;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeout: 10_000 }
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; duration?: string }>;
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationRaw =
    Number.parseFloat(parsed.format?.duration || '') ||
    Number.parseFloat(videoStream?.duration || '') ||
    Number.parseFloat(audioStream?.duration || '') ||
    0;

  return {
    durationSeconds: Number.isFinite(durationRaw) ? Math.round(durationRaw * 100) / 100 : 0,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream?.codec_name || null,
    videoCodec: videoStream?.codec_name || null,
  };
}

export async function videoToAnimatedWebp(
  inputBuffer: Buffer,
  options: {
    durationSeconds?: number;
    packName?: string;
    publisher?: string;
    maxBytes?: number;
  } = {}
): Promise<ProcessedVideoResult> {
  const maxDuration = Math.min(10, Math.max(1, options.durationSeconds ?? appConfig.defaultStickerDuration));
  const maxBytes = options.maxBytes ?? 950 * 1024;
  const runId = crypto.randomBytes(6).toString('hex');
  const inputPath = resolveConfinedTempPath(`vid_in_${runId}.bin`);
  const outputPath = resolveConfinedTempPath(`vid_out_${runId}.webp`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const probe = await probeMediaStream(inputPath);
    if (!probe.hasVideo) {
      throw new Error('File yang dikirim tidak memiliki stream video yang valid.');
    }

    const actualDuration = Math.min(maxDuration, probe.durationSeconds > 0 ? probe.durationSeconds : maxDuration);
    const attempts = [
      { fps: 15, quality: 65, scale: 512 },
      { fps: 12, quality: 50, scale: 512 },
      { fps: 10, quality: 38, scale: 384 },
    ];

    let resultBuf: Buffer | null = null;
    for (const cfg of attempts) {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          inputPath,
          '-t',
          String(actualDuration),
          '-vf',
          `fps=${cfg.fps},scale=${cfg.scale}:${cfg.scale}:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
          '-vcodec',
          'libwebp',
          '-lossless',
          '0',
          '-compression_level',
          '4',
          '-q:v',
          String(cfg.quality),
          '-loop',
          '0',
          '-preset',
          'default',
          '-an',
          '-vsync',
          '0',
          outputPath,
        ],
        { timeout: 35_000 }
      );

      const rawWebp = fs.readFileSync(outputPath);
      resultBuf = attachStickerExif(rawWebp, options.packName, options.publisher);
      if (resultBuf.length <= maxBytes) break;
    }

    if (!resultBuf) {
      throw new Error('FFmpeg gagal menghasilkan animated WebP.');
    }

    return {
      webpBuffer: resultBuf,
      width: 512,
      height: 512,
      durationSeconds: actualDuration,
      sizeBytes: resultBuf.length,
      hasOriginalAudio: probe.hasAudio,
    };
  } finally {
    safeUnlink(inputPath);
    safeUnlink(outputPath);
  }
}

export async function audioToOpus(
  inputBuffer: Buffer,
  options: { maxDurationSeconds?: number; maxBytes?: number } = {}
): Promise<ProcessedAudioResult> {
  const maxDuration = Math.min(30, Math.max(1, options.maxDurationSeconds ?? Math.max(appConfig.defaultStickerDuration, 10)));
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const runId = crypto.randomBytes(6).toString('hex');
  const inputPath = resolveConfinedTempPath(`aud_in_${runId}.bin`);
  const outputPath = resolveConfinedTempPath(`aud_out_${runId}.ogg`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const probe = await probeMediaStream(inputPath);
    if (!probe.hasAudio) {
      throw new Error('Media tidak mengandung stream audio.');
    }

    const targetDuration = Math.min(maxDuration, probe.durationSeconds > 0 ? probe.durationSeconds : maxDuration);
    const bitrates = ['64k', '48k', '32k'];

    let opusBuf: Buffer | null = null;
    for (const br of bitrates) {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          inputPath,
          '-t',
          String(targetDuration),
          '-vn',
          '-sn',
          '-dn',
          '-map',
          '0:a:0',
          '-acodec',
          'libopus',
          '-b:a',
          br,
          '-vbr',
          'on',
          '-compression_level',
          '10',
          '-ar',
          '48000',
          '-ac',
          '1',
          '-f',
          'ogg',
          outputPath,
        ],
        { timeout: 25_000 }
      );

      const candidate = fs.readFileSync(outputPath);
      opusBuf = candidate;
      if (candidate.length <= maxBytes) break;
    }

    if (!opusBuf) {
      throw new Error('FFmpeg gagal mengonversi audio menjadi OGG/Opus.');
    }

    const verified = await probeMediaStream(outputPath);
    if (verified.hasVideo || verified.audioCodec !== 'opus') {
      throw new Error(`Validasi audio gagal: codec=${verified.audioCodec}, hasVideo=${verified.hasVideo}`);
    }

    return {
      opusBuffer: opusBuf,
      mimetype: 'audio/ogg; codecs=opus',
      durationSeconds: verified.durationSeconds || targetDuration,
      sizeBytes: opusBuf.length,
      codec: 'opus',
    };
  } finally {
    safeUnlink(inputPath);
    safeUnlink(outputPath);
  }
}

export function saveStickerPreview(jobId: string, webpBuffer: Buffer): string {
  const safeName = `${path.basename(jobId).replace(/[^a-zA-Z0-9_-]/g, '_')}.webp`;
  const dir = path.resolve(appConfig.stickerPreviewDir);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.resolve(dir, safeName);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error('Invalid preview path');
  }
  fs.writeFileSync(target, webpBuffer);
  return safeName;
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors
  }
}
