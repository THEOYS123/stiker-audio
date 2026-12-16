import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp, { type ResizeOptions } from 'sharp';
import { appConfig } from '../config';
import { resolveConfinedTempPath } from './security';
import type { AudioEditSettings, CropMode, MediaCapabilities, QualityPreset } from '../../shared/types';

const execFileAsync = promisify(execFile);

const CIRCLE_MASK_SVG_512 = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><circle cx="256" cy="256" r="254" fill="#ffffff"/></svg>'
);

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

export interface MediaStreamProbe {
  durationSeconds: number;
  hasVideo: boolean;
  hasAudio: boolean;
  audioCodec: string | null;
  videoCodec: string | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  width: number | null;
  height: number | null;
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

async function resolveImageCropOptions(
  inputBuffer: Buffer,
  cropMode: CropMode = 'AUTO'
): Promise<{ resizeCfg: ResizeOptions; circular: boolean }> {
  if (cropMode === 'CIRCULAR') {
    return {
      resizeCfg: {
        fit: 'cover',
        position: 'centre',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
      circular: true,
    };
  }
  if (cropMode === 'FILL' || cropMode === 'CENTER') {
    return {
      resizeCfg: {
        fit: 'cover',
        position: 'centre',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
      circular: false,
    };
  }
  if (cropMode === 'FIT') {
    return {
      resizeCfg: {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
      circular: false,
    };
  }

  // AUTO: use smart attention cover if aspect ratio is near-square (0.75..1.33), else transparent contain
  try {
    const meta = await sharp(inputBuffer, { failOn: 'none' }).rotate().metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w > 0 && h > 0) {
      const ratio = w / h;
      if (ratio >= 0.75 && ratio <= 1.33) {
        return {
          resizeCfg: {
            fit: 'cover',
            position: 'attention',
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          },
          circular: false,
        };
      }
    }
  } catch {
    // Fallback to clean FIT
  }
  return {
    resizeCfg: {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
    circular: false,
  };
}

function buildFfmpegScaleFilter(scale: number, cropMode: CropMode = 'AUTO', probe?: MediaStreamProbe): string {
  if (cropMode === 'CIRCULAR' || cropMode === 'FILL') {
    return (
      `scale=${scale}:${scale}:force_original_aspect_ratio=increase,crop=${scale}:${scale},setsar=1,format=rgba` +
      (scale !== 512 ? `,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000` : '')
    );
  }
  if (cropMode === 'CENTER') {
    return (
      `crop='min(iw,ih)':'min(iw,ih)',scale=${scale}:${scale},setsar=1,format=rgba` +
      (scale !== 512 ? `,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000` : '')
    );
  }
  if (cropMode === 'AUTO' && probe?.width && probe?.height) {
    const ratio = probe.width / probe.height;
    if (ratio >= 0.8 && ratio <= 1.25) {
      return (
        `scale=${scale}:${scale}:force_original_aspect_ratio=increase,crop=${scale}:${scale},setsar=1,format=rgba` +
        (scale !== 512 ? `,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000` : '')
      );
    }
  }
  return `scale=${scale}:${scale}:force_original_aspect_ratio=decrease,setsar=1,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
}

function getQualityLadder(preset: QualityPreset = 'BALANCED'): Array<{ fps: number; quality: number; scale: number }> {
  if (preset === 'SMALL') {
    return [
      { fps: 10, quality: 45, scale: 384 },
      { fps: 8, quality: 32, scale: 384 },
      { fps: 6, quality: 24, scale: 320 },
    ];
  }
  if (preset === 'HIGH') {
    return [
      { fps: 18, quality: 80, scale: 512 },
      { fps: 15, quality: 68, scale: 512 },
      { fps: 12, quality: 52, scale: 512 },
      { fps: 10, quality: 40, scale: 384 },
    ];
  }
  return [
    { fps: 15, quality: 65, scale: 512 },
    { fps: 12, quality: 50, scale: 512 },
    { fps: 10, quality: 38, scale: 384 },
    { fps: 8, quality: 28, scale: 384 },
  ];
}

async function renderPreparedImagePng(
  inputBuffer: Buffer,
  cropMode: CropMode = 'AUTO'
): Promise<Buffer> {
  const { resizeCfg, circular } = await resolveImageCropOptions(inputBuffer, cropMode);
  let pipeline = sharp(inputBuffer, { failOn: 'error' })
    .rotate()
    .resize(512, 512, resizeCfg)
    .ensureAlpha();

  if (circular) {
    pipeline = pipeline.composite([{ input: CIRCLE_MASK_SVG_512, blend: 'dest-in' }]);
  }

  return pipeline.png({ compressionLevel: 6 }).toBuffer();
}

export async function generateImageStickerPreview(
  inputBuffer: Buffer,
  cropMode: CropMode = 'AUTO'
): Promise<ProcessedImageResult> {
  const preparedPng = await renderPreparedImagePng(inputBuffer, cropMode);
  const candidate = await sharp(preparedPng)
    .webp({ quality: 84, alphaQuality: 95, effort: 4 })
    .toBuffer();
  const finalBuffer = attachStickerExif(candidate, 'STICKER SOUND BOT', 'Sticker Studio Preview');
  return {
    webpBuffer: finalBuffer,
    width: 512,
    height: 512,
    sizeBytes: finalBuffer.length,
  };
}

export async function imageToWebpSticker(
  inputBuffer: Buffer,
  options: {
    packName?: string;
    publisher?: string;
    maxBytes?: number;
    cropMode?: CropMode;
    qualityPreset?: QualityPreset;
  } = {}
): Promise<ProcessedImageResult> {
  const defaultMax = options.qualityPreset === 'SMALL' ? 110 * 1024 : options.qualityPreset === 'HIGH' ? 320 * 1024 : 180 * 1024;
  const maxBytes = options.maxBytes ?? defaultMax;
  const qualities =
    options.qualityPreset === 'SMALL'
      ? [65, 50, 35]
      : options.qualityPreset === 'HIGH'
        ? [95, 85, 72]
        : [85, 72, 58, 42];
  const preparedPng = await renderPreparedImagePng(inputBuffer, options.cropMode || 'AUTO');

  let finalBuffer: Buffer | null = null;
  for (const quality of qualities) {
    const candidate = await sharp(preparedPng)
      .webp({ quality, alphaQuality: 94, effort: 4 })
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
  options: {
    durationSeconds?: number;
    packName?: string;
    publisher?: string;
    maxBytes?: number;
    cropMode?: CropMode;
    qualityPreset?: QualityPreset;
  } = {}
): Promise<ProcessedImageResult> {
  const maxAllowed = Math.min(10, Math.max(1, appConfig.soundStickerAudioMaxSeconds));
  const duration = Math.min(maxAllowed, Math.max(1, options.durationSeconds ?? 2));
  const maxBytes = options.maxBytes ?? appConfig.soundStickerWebpMaxBytes;
  const runId = crypto.randomBytes(6).toString('hex');
  const pngPath = resolveConfinedTempPath(`img_anim_in_${runId}.png`);
  const outPath = resolveConfinedTempPath(`img_anim_out_${runId}.webp`);

  try {
    const normalizedPng = await renderPreparedImagePng(inputBuffer, options.cropMode || 'AUTO');
    fs.writeFileSync(pngPath, normalizedPng);

    const qualities =
      options.qualityPreset === 'SMALL'
        ? [62, 46, 32]
        : options.qualityPreset === 'HIGH'
          ? [90, 78, 62]
          : [80, 64, 48];
    let webpBuffer: Buffer | null = null;
    for (const q of qualities) {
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
          'fps=4,format=rgba',
          '-vcodec',
          'libwebp',
          '-lossless',
          '0',
          '-q:v',
          String(q),
          '-loop',
          '0',
          '-an',
          '-vsync',
          'cfr',
          outPath,
        ],
        { timeout: 20_000 }
      );

      const raw = fs.readFileSync(outPath);
      webpBuffer = attachStickerExif(raw, options.packName, options.publisher);
      if (webpBuffer.length <= maxBytes) break;
    }

    if (!webpBuffer) {
      throw new Error('FFmpeg gagal membuat animated WebP dari gambar.');
    }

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

export async function probeMediaStream(filePath: string): Promise<MediaStreamProbe> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeout: 10_000 }
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      duration?: string;
      sample_rate?: string;
      channels?: number;
      width?: number;
      height?: number;
    }>;
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationRaw =
    Number.parseFloat(parsed.format?.duration || '') ||
    Number.parseFloat(videoStream?.duration || '') ||
    Number.parseFloat(audioStream?.duration || '') ||
    0;

  const sr = audioStream?.sample_rate ? Number.parseInt(audioStream.sample_rate, 10) : null;

  return {
    durationSeconds: Number.isFinite(durationRaw) ? Math.round(durationRaw * 100) / 100 : 0,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream?.codec_name || null,
    videoCodec: videoStream?.codec_name || null,
    audioSampleRate: sr && Number.isFinite(sr) ? sr : null,
    audioChannels: audioStream?.channels ? Number(audioStream.channels) : null,
    width: videoStream?.width ? Number(videoStream.width) : null,
    height: videoStream?.height ? Number(videoStream.height) : null,
  };
}

export async function validateAudioBufferInput(
  buffer: Buffer,
  options: { maxBytes?: number; maxDurationSeconds?: number } = {}
): Promise<{
  valid: boolean;
  error?: string;
  probe?: MediaStreamProbe;
}> {
  const maxBytes = options.maxBytes ?? appConfig.maxAudioSizeMb * 1024 * 1024;
  if (!buffer || buffer.length < 32) {
    return { valid: false, error: 'File audio kosong atau terlalu kecil.' };
  }
  if (buffer.length > maxBytes) {
    return {
      valid: false,
      error: `Ukuran audio melebihi batas maksimum (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    };
  }

  const runId = crypto.randomBytes(6).toString('hex');
  const tempPath = resolveConfinedTempPath(`aud_probe_${runId}.bin`);
  try {
    fs.writeFileSync(tempPath, buffer);
    const probe = await probeMediaStream(tempPath);
    if (!probe.hasAudio || !probe.audioCodec) {
      return {
        valid: false,
        error: 'File yang dikirim tidak memiliki stream audio yang valid.',
      };
    }
    if (probe.durationSeconds <= 0) {
      return {
        valid: false,
        error: 'Durasi audio tidak terbaca atau file audio rusak.',
      };
    }
    if (options.maxDurationSeconds && probe.durationSeconds > options.maxDurationSeconds * 6) {
      return {
        valid: false,
        error: `Durasi audio terlalu panjang (${Math.round(probe.durationSeconds)}s). Kirim audio lebih pendek atau gunakan potongan.`,
      };
    }
    return { valid: true, probe };
  } catch {
    return {
      valid: false,
      error: 'Format audio tidak didukung atau file rusak. Gunakan MP3, WAV, M4A, OGG, atau Voice Note WhatsApp.',
    };
  } finally {
    safeUnlink(tempPath);
  }
}

export async function videoToAnimatedWebp(
  inputBuffer: Buffer,
  options: {
    durationSeconds?: number;
    trimStartSeconds?: number | null;
    trimEndSeconds?: number | null;
    cropMode?: CropMode;
    qualityPreset?: QualityPreset;
    packName?: string;
    publisher?: string;
    maxBytes?: number;
  } = {}
): Promise<ProcessedVideoResult> {
  const maxDuration = Math.min(
    30,
    Math.max(1, options.durationSeconds ?? appConfig.defaultStickerDuration)
  );
  const maxBytes = options.maxBytes ?? appConfig.soundStickerWebpMaxBytes;
  const cropMode = options.cropMode || 'AUTO';
  const qualityPreset = options.qualityPreset || 'BALANCED';
  const runId = crypto.randomBytes(6).toString('hex');
  const inputPath = resolveConfinedTempPath(`vid_in_${runId}.bin`);
  const maskPath = resolveConfinedTempPath(`vid_mask_${runId}.png`);
  const outputPath = resolveConfinedTempPath(`vid_out_${runId}.webp`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const probe = await probeMediaStream(inputPath);
    if (!probe.hasVideo) {
      throw new Error('File yang dikirim tidak memiliki stream video yang valid.');
    }

    if (cropMode === 'CIRCULAR') {
      const maskBuf = await sharp(CIRCLE_MASK_SVG_512).png().toBuffer();
      fs.writeFileSync(maskPath, maskBuf);
    }

    const trimStart =
      typeof options.trimStartSeconds === 'number' && options.trimStartSeconds >= 0 ? options.trimStartSeconds : 0;
    const requestedTrimDur =
      typeof options.trimEndSeconds === 'number' && options.trimEndSeconds > trimStart
        ? options.trimEndSeconds - trimStart
        : null;
    const availableDuration = probe.durationSeconds > 0 ? Math.max(0.5, probe.durationSeconds - trimStart) : maxDuration;
    const actualDuration = Math.min(maxDuration, requestedTrimDur ? Math.min(requestedTrimDur, availableDuration) : availableDuration);

    const attempts = getQualityLadder(qualityPreset);
    let resultBuf: Buffer | null = null;
    for (const cfg of attempts) {
      const seekArgs = trimStart > 0 ? ['-ss', String(trimStart)] : [];
      const baseScale = `fps=${cfg.fps},${buildFfmpegScaleFilter(cfg.scale, cropMode, probe)}`;

      const ffmpegArgs: string[] = ['-y', ...seekArgs, '-i', inputPath];
      if (cropMode === 'CIRCULAR') {
        ffmpegArgs.push(
          '-i',
          maskPath,
          '-t',
          String(actualDuration),
          '-filter_complex',
          `[0:v]${baseScale}[vid];[1:v]format=gray[mask];[vid][mask]alphamerge[outv]`,
          '-map',
          '[outv]'
        );
      } else {
        ffmpegArgs.push('-t', String(actualDuration), '-vf', baseScale);
      }

      ffmpegArgs.push(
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
        'cfr',
        outputPath
      );

      await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 35_000 });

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
      durationSeconds: Math.round(actualDuration * 100) / 100,
      sizeBytes: resultBuf.length,
      hasOriginalAudio: probe.hasAudio,
    };
  } finally {
    safeUnlink(inputPath);
    safeUnlink(maskPath);
    safeUnlink(outputPath);
  }
}

function buildAudioFilterChain(
  settings: Partial<AudioEditSettings> | undefined,
  targetDuration: number
): string[] {
  const filters: string[] = [];
  const volumePct = Number(settings?.volumePercent);
  if (Number.isFinite(volumePct) && volumePct !== 100) {
    const clampedVol = Math.min(300, Math.max(20, volumePct));
    filters.push(`volume=${(clampedVol / 100).toFixed(2)}`);
  }
  if (settings?.normalize) {
    filters.push('dynaudnorm=f=150:g=15');
  }
  const fadeIn = Number(settings?.fadeInSeconds);
  if (Number.isFinite(fadeIn) && fadeIn > 0) {
    const clampedIn = Math.min(3, Math.max(0.1, fadeIn));
    filters.push(`afade=t=in:st=0:d=${clampedIn.toFixed(2)}`);
  }
  const fadeOut = Number(settings?.fadeOutSeconds);
  if (Number.isFinite(fadeOut) && fadeOut > 0 && targetDuration > 0.3) {
    const clampedOut = Math.min(3, Math.max(0.1, Math.min(fadeOut, targetDuration * 0.5)));
    const startOut = Math.max(0, targetDuration - clampedOut);
    filters.push(`afade=t=out:st=${startOut.toFixed(2)}:d=${clampedOut.toFixed(2)}`);
  }
  return filters;
}

async function encodeOpusFromPath(
  sourcePath: string,
  outputPath: string,
  targetDuration: number,
  maxBytes: number,
  seekSeconds = 0,
  qualityPreset: QualityPreset = 'BALANCED',
  audioFilters: string[] = [],
  streamLoop = false
): Promise<Buffer> {
  const bitrates =
    qualityPreset === 'HIGH'
      ? ['96k', '64k', '48k', '32k']
      : qualityPreset === 'SMALL'
        ? ['32k', '24k', '16k']
        : ['64k', '48k', '32k', '24k'];
  let opusBuf: Buffer | null = null;
  const seekArgs = seekSeconds > 0 ? ['-ss', String(seekSeconds)] : [];
  const loopArgs = streamLoop ? ['-stream_loop', '-1'] : [];
  const filterArgs = audioFilters.length > 0 ? ['-af', audioFilters.join(',')] : [];

  for (const br of bitrates) {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        ...loopArgs,
        ...seekArgs,
        '-i',
        sourcePath,
        '-t',
        String(targetDuration),
        '-vn',
        '-sn',
        '-dn',
        '-map',
        '0:a:0',
        ...filterArgs,
        '-c:a',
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

  if (!opusBuf || opusBuf.length === 0) {
    throw new Error('FFmpeg menghasilkan buffer OGG/Opus kosong.');
  }
  return opusBuf;
}

export async function audioToOpus(
  inputBuffer: Buffer,
  options: {
    maxDurationSeconds?: number;
    trimStartSeconds?: number | null;
    trimEndSeconds?: number | null;
    qualityPreset?: QualityPreset;
    maxBytes?: number;
    twoPass?: boolean;
    audioEdit?: Partial<AudioEditSettings>;
  } = {}
): Promise<ProcessedAudioResult> {
  const maxDuration = Math.min(
    30,
    Math.max(1, options.maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds)
  );
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const qualityPreset = options.qualityPreset || 'BALANCED';
  const runId = crypto.randomBytes(6).toString('hex');
  const inputPath = resolveConfinedTempPath(`aud_in_${runId}.bin`);
  const wavPath = resolveConfinedTempPath(`aud_mid_${runId}.wav`);
  const outputPath = resolveConfinedTempPath(`aud_out_${runId}.ogg`);

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const probe = await probeMediaStream(inputPath);
    if (!probe.hasAudio) {
      throw new Error('Media tidak mengandung stream audio.');
    }

    const trimStart =
      typeof options.audioEdit?.trimStart === 'number' && options.audioEdit.trimStart >= 0
        ? options.audioEdit.trimStart
        : typeof options.trimStartSeconds === 'number' && options.trimStartSeconds >= 0
          ? options.trimStartSeconds
          : 0;
    const rawTrimEnd =
      typeof options.audioEdit?.trimEnd === 'number' && options.audioEdit.trimEnd > trimStart
        ? options.audioEdit.trimEnd
        : typeof options.trimEndSeconds === 'number' && options.trimEndSeconds > trimStart
          ? options.trimEndSeconds
          : null;

    const requestedTrimDur = rawTrimEnd ? rawTrimEnd - trimStart : null;
    const availableDuration = probe.durationSeconds > 0 ? Math.max(0.5, probe.durationSeconds - trimStart) : maxDuration;
    const shouldLoop = Boolean(options.audioEdit?.loopToFit) && availableDuration < maxDuration;
    const targetDuration = shouldLoop
      ? maxDuration
      : Math.min(maxDuration, requestedTrimDur ? Math.min(requestedTrimDur, availableDuration) : availableDuration);
    const audioFilters = buildAudioFilterChain(options.audioEdit, targetDuration);

    let opusBuf: Buffer | null = null;
    let verified: MediaStreamProbe | null = null;

    if (!options.twoPass && !shouldLoop) {
      try {
        opusBuf = await encodeOpusFromPath(
          inputPath,
          outputPath,
          targetDuration,
          maxBytes,
          trimStart,
          qualityPreset,
          audioFilters,
          false
        );
        verified = await probeMediaStream(outputPath);
        if (verified.hasVideo || !verified.hasAudio || verified.audioCodec !== 'opus' || verified.durationSeconds <= 0) {
          opusBuf = null;
        }
      } catch {
        opusBuf = null;
      }
    }

    if (!opusBuf) {
      const seekArgs = trimStart > 0 ? ['-ss', String(trimStart)] : [];
      const segmentLimit = shouldLoop
        ? Math.min(availableDuration, requestedTrimDur ?? availableDuration)
        : targetDuration;

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          ...seekArgs,
          '-i',
          inputPath,
          '-t',
          String(Math.max(0.4, segmentLimit)),
          '-vn',
          '-sn',
          '-dn',
          '-map',
          '0:a:0',
          '-ar',
          '48000',
          '-ac',
          '1',
          '-c:a',
          'pcm_s16le',
          wavPath,
        ],
        { timeout: 25_000 }
      );

      opusBuf = await encodeOpusFromPath(
        wavPath,
        outputPath,
        targetDuration,
        maxBytes,
        0,
        qualityPreset,
        audioFilters,
        shouldLoop
      );
      verified = await probeMediaStream(outputPath);
    }

    if (!verified || verified.hasVideo || !verified.hasAudio || verified.audioCodec !== 'opus') {
      throw new Error(
        `Validasi audio gagal: codec=${verified?.audioCodec || 'unknown'}, hasVideo=${Boolean(verified?.hasVideo)}`
      );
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
    safeUnlink(wavPath);
    safeUnlink(outputPath);
  }
}

export async function processAudioWithEditor(
  inputBuffer: Buffer,
  options: {
    audioEdit?: Partial<AudioEditSettings>;
    maxDurationSeconds?: number;
    qualityPreset?: QualityPreset;
    maxBytes?: number;
  } = {}
): Promise<ProcessedAudioResult> {
  return audioToOpus(inputBuffer, {
    maxDurationSeconds: options.maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds,
    trimStartSeconds: options.audioEdit?.trimStart ?? null,
    trimEndSeconds: options.audioEdit?.trimEnd ?? null,
    qualityPreset: options.qualityPreset || 'BALANCED',
    maxBytes: options.maxBytes,
    audioEdit: options.audioEdit,
  });
}

export async function extractAudioFromVideo(
  videoBuffer: Buffer,
  options: {
    maxDurationSeconds?: number;
    audioEdit?: Partial<AudioEditSettings>;
    qualityPreset?: QualityPreset;
  } = {}
): Promise<ProcessedAudioResult> {
  const runId = crypto.randomBytes(6).toString('hex');
  const videoPath = resolveConfinedTempPath(`vextract_${runId}.bin`);
  try {
    fs.writeFileSync(videoPath, videoBuffer);
    const probe = await probeMediaStream(videoPath);
    if (!probe.hasAudio) {
      throw new Error('Video tidak memiliki stream audio untuk diekstrak.');
    }
  } finally {
    safeUnlink(videoPath);
  }

  return audioToOpus(videoBuffer, {
    maxDurationSeconds: options.maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds,
    qualityPreset: options.qualityPreset || 'BALANCED',
    audioEdit: options.audioEdit,
    twoPass: true,
  });
}

export async function mixAudioTracksToOpus(
  primaryMediaBuffer: Buffer,
  overlayAudioBuffer: Buffer,
  options: {
    maxDurationSeconds?: number;
    qualityPreset?: QualityPreset;
    maxBytes?: number;
    audioEdit?: Partial<AudioEditSettings>;
  } = {}
): Promise<ProcessedAudioResult> {
  const maxDuration = Math.min(
    30,
    Math.max(1, options.maxDurationSeconds ?? appConfig.soundStickerAudioMaxSeconds)
  );
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const qualityPreset = options.qualityPreset || 'BALANCED';
  const runId = crypto.randomBytes(6).toString('hex');
  const primaryPath = resolveConfinedTempPath(`mix_a_${runId}.bin`);
  const overlayPath = resolveConfinedTempPath(`mix_b_${runId}.bin`);
  const mixedWavPath = resolveConfinedTempPath(`mix_mid_${runId}.wav`);
  const outputPath = resolveConfinedTempPath(`mix_out_${runId}.ogg`);

  try {
    fs.writeFileSync(primaryPath, primaryMediaBuffer);
    fs.writeFileSync(overlayPath, overlayAudioBuffer);

    const probePrimary = await probeMediaStream(primaryPath);
    const probeOverlay = await probeMediaStream(overlayPath);
    if (!probePrimary.hasAudio) {
      throw new Error('Video/audio utama tidak memiliki stream audio untuk di-mix.');
    }
    if (!probeOverlay.hasAudio) {
      throw new Error('Audio tambahan tidak valid untuk di-mix.');
    }

    const targetDuration = Math.min(
      maxDuration,
      Math.max(1, probePrimary.durationSeconds > 0 ? probePrimary.durationSeconds : maxDuration)
    );

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        primaryPath,
        '-stream_loop',
        '-1',
        '-i',
        overlayPath,
        '-t',
        String(targetDuration),
        '-filter_complex',
        '[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono[a0];[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,volume=0.85[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2,dynaudnorm=f=150:g=15[outa]',
        '-map',
        '[outa]',
        '-ar',
        '48000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        mixedWavPath,
      ],
      { timeout: 30_000 }
    );

    const audioFilters = buildAudioFilterChain(options.audioEdit, targetDuration);
    const opusBuf = await encodeOpusFromPath(
      mixedWavPath,
      outputPath,
      targetDuration,
      maxBytes,
      0,
      qualityPreset,
      audioFilters,
      false
    );
    const verified = await probeMediaStream(outputPath);
    if (!verified || verified.hasVideo || !verified.hasAudio || verified.audioCodec !== 'opus') {
      throw new Error('Hasil mixing audio gagal validasi OGG/Opus.');
    }

    return {
      opusBuffer: opusBuf,
      mimetype: 'audio/ogg; codecs=opus',
      durationSeconds: verified.durationSeconds || targetDuration,
      sizeBytes: opusBuf.length,
      codec: 'opus',
    };
  } finally {
    safeUnlink(primaryPath);
    safeUnlink(overlayPath);
    safeUnlink(mixedWavPath);
    safeUnlink(outputPath);
  }
}

export async function generateAudioPreviewOpus(
  audioBuffer: Buffer,
  audioEdit?: Partial<AudioEditSettings>,
  maxDurationSeconds = appConfig.soundStickerAudioMaxSeconds
): Promise<ProcessedAudioResult> {
  return processAudioWithEditor(audioBuffer, {
    audioEdit,
    maxDurationSeconds,
    qualityPreset: 'BALANCED',
  });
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

