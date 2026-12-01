import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { appConfig } from '../config';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('::ffff:')) {
      const mappedV4 = normalized.slice('::ffff:'.length);
      return isPrivateOrReservedIp(mappedV4);
    }
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hanya protokol HTTP/HTTPS publik yang diizinkan.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URL tidak boleh menyertakan kredensial login.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Host internal atau metadata tidak diizinkan.');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Alamat IP privat atau loopback diblokir.');
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Hostname media tidak dapat diresolusi.');
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Hostname mengarah ke alamat IP internal yang diblokir.');
    }
  }

  return parsed;
}

export async function safeFetchBuffer(
  rawUrl: string,
  options: { maxBytes: number; timeoutMs?: number; allowedContentTypes?: string[]; maxRedirects?: number }
): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? appConfig.downloadTimeoutMs;
  const maxRedirects = options.maxRedirects ?? 4;
  let currentUrl = (await assertSafePublicUrl(rawUrl)).toString();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'StickerSoundBot/1.0 (+https://railway.app)',
          Accept: '*/*',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error('Redirect media tidak valid.');
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = (await assertSafePublicUrl(nextUrl)).toString();
        continue;
      }

      if (!res.ok) {
        throw new Error(`Gagal mengunduh media (HTTP ${res.status}).`);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (
        options.allowedContentTypes &&
        options.allowedContentTypes.length > 0 &&
        !options.allowedContentTypes.some((prefix) => contentType.includes(prefix))
      ) {
        throw new Error(`Tipe konten tidak didukung (${contentType || 'unknown'}).`);
      }

      const contentLengthHeader = res.headers.get('content-length');
      if (contentLengthHeader) {
        const expectedBytes = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(expectedBytes) && expectedBytes > options.maxBytes) {
          throw new Error(`Ukuran file melebihi batas maksimum (${Math.round(options.maxBytes / (1024 * 1024))} MB).`);
        }
      }

      if (!res.body) {
        throw new Error('Respons media kosong.');
      }

      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > options.maxBytes) {
            await reader.cancel();
            throw new Error(`Ukuran file melebihi batas maksimum (${Math.round(options.maxBytes / (1024 * 1024))} MB).`);
          }
          chunks.push(Buffer.from(value));
        }
      }

      return {
        buffer: Buffer.concat(chunks),
        contentType,
        finalUrl: currentUrl,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Terlalu banyak pengalihan URL (redirect).');
}

export function resolveConfinedTempPath(filename: string): string {
  const baseDir = path.resolve(appConfig.tempDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid temporary file path.');
  }
  return resolved;
}
