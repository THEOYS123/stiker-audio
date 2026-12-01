import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'password',
      'token',
      'authorization',
      'headers.authorization',
      'pairingCode',
      'mediaKey',
      'creds',
      'secret',
      '*.password',
      '*.token',
      '*.pairingCode',
      '*.mediaKey',
    ],
    censor: '[REDACTED]',
  },
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|token|secret|key)=([^\s&]+)/gi, '$1=[REDACTED]')
    .slice(0, 500);
}
