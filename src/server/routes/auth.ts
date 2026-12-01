import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import { recordAuditLog } from '../services/adminService';

const SIGNING_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface RateBucket {
  count: number;
  resetAt: number;
}
const authBuckets = new Map<string, RateBucket>();

export function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const bucket = authBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      authBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxRequests) {
      res.status(429).json({ error: 'Terlalu banyak percobaan. Silakan tunggu sebentar.' });
      return;
    }
    bucket.count += 1;
    next();
  };
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordScrypt(password: string, stored: string): boolean {
  const [salt, hexHash] = stored.split(':');
  if (!salt || !hexHash) return false;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function safeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signToken(username: string): { token: string; expiresAt: string } {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payloadObj = { sub: username, exp };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyBearerToken(token: string): { sub: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(payloadB64).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as { sub?: string; exp?: number };
    if (!parsed.sub || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return { sub: parsed.sub, exp: parsed.exp };
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  dashboardUser?: string;
}

export function requireDashboardAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autentikasi administrator diperlukan.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const claims = verifyBearerToken(token);
  if (!claims) {
    res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir.' });
    return;
  }
  req.dashboardUser = claims.sub;
  next();
}

function getStoredDashboardAuth(): { username: string; password_hash: string } | null {
  const db = getDb();
  const row = db.prepare('SELECT username, password_hash FROM dashboard_auth WHERE id = 1').get() as
    | { username: string; password_hash: string }
    | undefined;
  return row || null;
}

export function createAuthRouter(): Router {
  const router = Router();
  const limiter = createRateLimiter(15, 60_000);

  router.get('/state', (_req, res) => {
    const envConfigured = Boolean(appConfig.dashboardPassword);
    const dbAuth = getStoredDashboardAuth();
    const needsBootstrap = !envConfigured && !dbAuth;
    res.json({
      mode: needsBootstrap ? 'bootstrap' : 'login',
      usernameHint: envConfigured ? appConfig.dashboardUsername : dbAuth?.username || appConfig.dashboardUsername,
      envManaged: envConfigured,
    });
  });

  router.post('/bootstrap', limiter, (req, res) => {
    if (appConfig.dashboardPassword) {
      res.status(409).json({ error: 'Password dashboard dikelola melalui environment variable.' });
      return;
    }
    const existing = getStoredDashboardAuth();
    if (existing) {
      res.status(409).json({ error: 'Akun administrator dashboard sudah diklaim sebelumnya.' });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : appConfig.dashboardUsername;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!username || username.length < 3 || username.length > 40) {
      res.status(400).json({ error: 'Username harus 3-40 karakter.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password minimal 8 karakter.' });
      return;
    }

    const hash = hashPasswordScrypt(password);
    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(`
      INSERT INTO dashboard_auth (id, username, password_hash, created_at, updated_at)
      VALUES (1, ?, ?, ?, ?)
    `).run(username, hash, now, now);

    recordAuditLog({
      actorJid: 'DASHBOARD',
      actorPhone: username,
      action: 'BOOTSTRAP_ADMIN',
      target: username,
      result: 'SUCCESS',
    });

    const signed = signToken(username);
    res.json({
      username,
      token: signed.token,
      expiresAt: signed.expiresAt,
    });
  });

  router.post('/login', limiter, (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'Username dan password wajib diisi.' });
      return;
    }

    // Configured env password always takes precedence
    if (appConfig.dashboardPassword) {
      const userOk = safeEqualStrings(username, appConfig.dashboardUsername);
      const passOk = safeEqualStrings(password, appConfig.dashboardPassword);
      if (!userOk || !passOk) {
        res.status(401).json({ error: 'Username atau password salah.' });
        return;
      }
      const signed = signToken(username);
      res.json({ username, token: signed.token, expiresAt: signed.expiresAt });
      return;
    }

    const dbAuth = getStoredDashboardAuth();
    if (!dbAuth) {
      res.status(409).json({ error: 'Setup awal diperlukan sebelum login.' });
      return;
    }

    const userOk = safeEqualStrings(username, dbAuth.username);
    const passOk = verifyPasswordScrypt(password, dbAuth.password_hash);
    if (!userOk || !passOk) {
      res.status(401).json({ error: 'Username atau password salah.' });
      return;
    }

    const signed = signToken(dbAuth.username);
    res.json({ username: dbAuth.username, token: signed.token, expiresAt: signed.expiresAt });
  });

  router.get('/me', requireDashboardAuth, (req: AuthenticatedRequest, res) => {
    res.json({ username: req.dashboardUser });
  });

  return router;
}
