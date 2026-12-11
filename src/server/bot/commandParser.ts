import type { CropMode, QualityPreset } from '../../shared/types';

export interface ParsedBotCommand {
  command: string;
  argsText: string;
  prefixUsed: '' | '!' | '.';
  isAdminCommand: boolean;
}

const USER_COMMANDS = new Set([
  'menu',
  'help',
  'start',
  'stiker',
  'sticker',
  'sound',
  'status',
  'info',
  'batal',
  'cancel',
  'bug',
  'report',
  'bugreport',
  'myreports',
  'riwayat',
  'history',
  'ulangi',
  'retry',
  'progress',
  'potong',
  'crop',
  'kualitas',
  'quality',
  'startinfo',
  'stopinfo',
  'health',
]);

const ADMIN_COMMANDS = new Set([
  'admin',
  'adminlist',
  'addadmin',
  'removeadmin',
  'admininfo',
  'admincheck',
  'permissions',
  'setpermission',
  'config',
  'setname',
  'setwelcome',
  'resetwelcome',
  'setdescription',
  'setfooter',
  'setlanguage',
  'users',
  'activeusers',
  'newusers',
  'searchuser',
  'user',
  'stats',
  'topuser',
  'broadcast',
  'broadcasthelp',
  'broadcastpreview',
  'broadcaststats',
  'broadcastcancel',
  'buglist',
  'bugdetail',
  'bugreview',
  'bugresolve',
  'bugnote',
  'bugstats',
  'updatecheck',
  'updatehistory',
  'updatehealth',
]);

/**
 * Parses a command ONLY from the start of the message.
 * Supports no-prefix, `!`, and `.` for user commands.
 * Admin commands require `!` or `.`, except exact `admin` or verified admin commands.
 * Never triggers mid-sentence (e.g. "tolong buka menu" -> null).
 */
export function parseBotCommand(rawText: string, options: { allowUnprefixedAdmin?: boolean } = {}): ParsedBotCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  let prefixUsed: '' | '!' | '.' = '';
  let body = trimmed;
  if (trimmed.startsWith('!') || trimmed.startsWith('.')) {
    prefixUsed = trimmed[0] as '!' | '.';
    body = trimmed.slice(1).trimStart();
  }

  if (!body) return null;

  const firstSpace = body.search(/\s/);
  const token = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase();
  const argsText = firstSpace === -1 ? '' : body.slice(firstSpace + 1).trim();

  if (USER_COMMANDS.has(token)) {
    return {
      command: token,
      argsText,
      prefixUsed,
      isAdminCommand: false,
    };
  }

  if (ADMIN_COMMANDS.has(token)) {
    if (prefixUsed !== '' || token === 'admin' || options.allowUnprefixedAdmin) {
      return {
        command: token,
        argsText,
        prefixUsed,
        isAdminCommand: true,
      };
    }
  }

  return null;
}

function parseTimeToken(token: string): number | null {
  const clean = token.trim();
  if (!clean) return null;

  // Format: mm:ss or hh:mm:ss
  if (clean.includes(':')) {
    const parts = clean.split(':').map((p) => Number.parseFloat(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return null;
  }

  // Plain seconds e.g. "2", "5.5", "2s"
  const sec = Number.parseFloat(clean.replace(/s$/i, ''));
  return Number.isFinite(sec) && sec >= 0 ? sec : null;
}

export function parseTrimRange(
  argsText: string,
  maxDurationSeconds = 10
): { ok: true; startSeconds: number; endSeconds: number; formatted: string } | { ok: false; error: string } {
  const cleaned = argsText.trim();
  if (!cleaned) {
    return {
      ok: false,
      error: 'Format: *potong 00:02-00:05* (atau *potong 2-6*).',
    };
  }

  const parts = cleaned.split(/\s*(?:-|sampai|to)\s*/i);
  if (parts.length !== 2) {
    return {
      ok: false,
      error: 'Format waktu tidak valid. Contoh: *potong 00:02-00:05* atau *potong 1-5*.',
    };
  }

  const startSeconds = parseTimeToken(parts[0]);
  const endSeconds = parseTimeToken(parts[1]);
  if (startSeconds === null || endSeconds === null) {
    return {
      ok: false,
      error: 'Waktu tidak valid. Gunakan format detik atau mm:ss, contoh *potong 00:02-00:05*.',
    };
  }

  if (endSeconds <= startSeconds) {
    return {
      ok: false,
      error: 'Waktu akhir harus lebih besar dari waktu mulai.',
    };
  }

  const dur = endSeconds - startSeconds;
  if (dur > maxDurationSeconds) {
    return {
      ok: false,
      error: `Durasi potongan (${dur.toFixed(1)} detik) melebihi batas maksimal ${maxDurationSeconds} detik.`,
    };
  }

  const fmt = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return {
    ok: true,
    startSeconds,
    endSeconds,
    formatted: `${fmt(startSeconds)}-${fmt(endSeconds)}`,
  };
}

export function parseCropArg(argsText: string): CropMode | null {
  const normalized = argsText.trim().toUpperCase();
  if (normalized === 'FIT' || normalized === 'FILL' || normalized === 'CENTER') {
    return normalized;
  }
  return null;
}

export function parseQualityArg(argsText: string): QualityPreset | null {
  const normalized = argsText.trim().toUpperCase();
  if (normalized === 'SMALL' || normalized === 'KECIL') return 'SMALL';
  if (normalized === 'BALANCED' || normalized === 'STANDAR' || normalized === 'NORMAL') return 'BALANCED';
  if (normalized === 'HIGH' || normalized === 'TINGGI' || normalized === 'HD') return 'HIGH';
  return null;
}
