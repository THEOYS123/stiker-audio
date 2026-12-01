import type {
  AdminRecord,
  AuditLogRecord,
  BotConfig,
  BroadcastRecipientRecord,
  BroadcastRecord,
  BugReportRecord,
  BugStatus,
  DashboardOverview,
  Permission,
  StickerJobRecord,
  UserRecord,
} from '../shared/types';

export interface AuthStateInfo {
  mode: 'bootstrap' | 'login';
  usernameHint: string;
  envManaged: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Non-JSON response
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data.error as string) || `Request gagal (${res.status})`);
  }
  return data as T;
}

export const api = {
  getAuthState: () => requestJson<AuthStateInfo>('/api/auth/state'),
  bootstrapAdmin: (username: string, password: string) =>
    requestJson<{ username: string; token: string; expiresAt: string }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    requestJson<{ username: string; token: string; expiresAt: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  getOverview: (token: string) => requestJson<DashboardOverview>('/api/dashboard/overview', {}, token),

  requestPairingCode: (token: string, phoneNumber: string) =>
    requestJson<{ ok: boolean; pairingCode?: string; whatsapp: DashboardOverview['whatsapp'] }>(
      '/api/whatsapp/pair',
      { method: 'POST', body: JSON.stringify({ phoneNumber }) },
      token
    ),
  switchQrFallback: (token: string) =>
    requestJson<{ ok: boolean; whatsapp: DashboardOverview['whatsapp'] }>(
      '/api/whatsapp/qr-fallback',
      { method: 'POST' },
      token
    ),
  reconnectWhatsApp: (token: string) =>
    requestJson<{ ok: boolean }>('/api/whatsapp/reconnect', { method: 'POST' }, token),
  disconnectWhatsApp: (token: string, clearAuth: boolean) =>
    requestJson<{ ok: boolean }>(
      '/api/whatsapp/disconnect',
      { method: 'POST', body: JSON.stringify({ clearAuth }) },
      token
    ),

  listUsers: (
    token: string,
    params: { search?: string; filter?: string; sort?: string; order?: string; page?: number; pageSize?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.filter) qs.set('filter', params.filter);
    if (params.sort) qs.set('sort', params.sort);
    if (params.order) qs.set('order', params.order);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<{
      users: UserRecord[];
      total: number;
      page: number;
      pageSize: number;
      stats: {
        totalUsers: number;
        activeToday: number;
        activeWeek: number;
        newToday: number;
        newMonth: number;
        totalUsage: number;
        totalSuccess: number;
        totalFailed: number;
        topMediaType: string;
        peakHour: string;
      };
    }>(`/api/users?${qs.toString()}`, {}, token);
  },

  getUserDetail: (token: string, id: string) =>
    requestJson<{ user: UserRecord; jobs: StickerJobRecord[] }>(`/api/users/${encodeURIComponent(id)}`, {}, token),

  deleteUser: (token: string, id: string) =>
    requestJson<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }, token),

  downloadUsersCsv: async (token: string) => {
    const res = await fetch('/api/users/export.csv', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, 'Gagal mengunduh CSV.');
    return res.text();
  },

  listJobs: (token: string, limit = 20) =>
    requestJson<{ jobs: StickerJobRecord[] }>(`/api/jobs?limit=${limit}`, {}, token),

  listAdmins: (token: string) => requestJson<{ admins: AdminRecord[] }>('/api/admins', {}, token),
  addAdmin: (token: string, payload: { phone: string; pushName?: string; permissions: Permission[] }) =>
    requestJson<{ admin: AdminRecord }>('/api/admins', { method: 'POST', body: JSON.stringify(payload) }, token),
  updateAdminPermissions: (token: string, phone: string, permissions: Permission[]) =>
    requestJson<{ admin: AdminRecord }>(
      `/api/admins/${encodeURIComponent(phone)}/permissions`,
      { method: 'PATCH', body: JSON.stringify({ permissions }) },
      token
    ),
  removeAdmin: (token: string, phone: string) =>
    requestJson<{ ok: boolean }>(`/api/admins/${encodeURIComponent(phone)}`, { method: 'DELETE' }, token),
  listAuditLogs: (token: string) => requestJson<{ logs: AuditLogRecord[] }>('/api/audit-logs?limit=100', {}, token),

  listBroadcasts: (token: string) =>
    requestJson<{ broadcasts: BroadcastRecord[]; eligibleRecipients: number }>('/api/broadcasts', {}, token),
  createBroadcast: (token: string, message: string, confirmImmediately = false) =>
    requestJson<{ broadcast: BroadcastRecord; targetCount: number }>(
      '/api/broadcasts',
      { method: 'POST', body: JSON.stringify({ message, confirmImmediately }) },
      token
    ),
  confirmBroadcast: (token: string, id: string) =>
    requestJson<{ broadcast: BroadcastRecord }>(`/api/broadcasts/${encodeURIComponent(id)}/confirm`, { method: 'POST' }, token),
  cancelBroadcast: (token: string, id: string) =>
    requestJson<{ ok: boolean }>(`/api/broadcasts/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, token),
  getBroadcastRecipients: (token: string, id: string) =>
    requestJson<{ recipients: BroadcastRecipientRecord[] }>(
      `/api/broadcasts/${encodeURIComponent(id)}/recipients`,
      {},
      token
    ),

  listBugs: (token: string, status: BugStatus | 'ALL' = 'ALL') =>
    requestJson<{ bugs: BugReportRecord[]; stats: Record<BugStatus | 'TOTAL', number> }>(
      `/api/bugs?status=${encodeURIComponent(status)}`,
      {},
      token
    ),
  updateBug: (token: string, bugId: string, payload: { status?: BugStatus; adminNote?: string }) =>
    requestJson<{ bug: BugReportRecord }>(
      `/api/bugs/${encodeURIComponent(bugId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  getConfig: (token: string) => requestJson<{ config: BotConfig }>('/api/config', {}, token),
  updateConfig: (token: string, payload: Partial<BotConfig>) =>
    requestJson<{ config: BotConfig }>('/api/config', { method: 'PUT', body: JSON.stringify(payload) }, token),
  resetWelcome: (token: string) =>
    requestJson<{ config: BotConfig }>('/api/config/reset-welcome', { method: 'POST' }, token),
  createBackup: (token: string) =>
    requestJson<{ ok: boolean; filename: string; sizeBytes: number }>('/api/system/backup', { method: 'POST' }, token),
  runCleanup: (token: string) =>
    requestJson<{ ok: boolean; deletedJobs: number; deletedPreviews: number }>(
      '/api/system/cleanup',
      { method: 'POST' },
      token
    ),
};
