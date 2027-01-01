import heroImage from '../assets/images/hero_obsidian_monolith_1797488418837.jpg';
import crestImage from '../assets/images/emblem_sovereign_crest_1797488415665.jpg';
import type {
  AuthUser,
  ClientDashboardData,
  CommandCatalogItem,
  LinkMethod,
  PaymentRequest,
  PlatformSettings,
  PublicOverview,
  QuotaSnapshot,
  SessionLinkPayload,
  SessionSettings,
  SessionStatus,
  TelegramStatus,
  WhatsappSession,
} from '../types';

export const ASSET_HERO_URL = heroImage;
export const ASSET_CREST_URL = crestImage;
export const ASSET_VIP_BANNER_URL = '/src/assets/images/banner_vip_card_1797488415946.jpg';

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `خطأ في الطلب (${res.status})`);
  }
  return data as T;
}

export function formatCairoDate(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

export function sessionStatusMeta(status: SessionStatus): { label: string; colorClass: string } {
  switch (status) {
    case 'connected':
      return { label: 'متصل ويعمل', colorClass: 'text-[#15803d] font-black' };
    case 'qr_ready':
      return { label: 'بانتظار مسح QR', colorClass: 'text-[#b45309] font-black' };
    case 'pairing_ready':
      return { label: 'كود الربط جاهز', colorClass: 'text-[#b45309] font-black' };
    case 'initializing':
      return { label: 'جارٍ التجهيز...', colorClass: 'text-[#4b5563] font-bold' };
    case 'paused_plan':
      return { label: 'موقوفة (حد الباقة)', colorClass: 'text-[#b45309] font-black' };
    case 'logged_out':
      return { label: 'تم تسجيل الخروج', colorClass: 'text-[#dc2626] font-black' };
    case 'error':
      return { label: 'خطأ في الاتصال', colorClass: 'text-[#dc2626] font-black' };
    default:
      return { label: 'غير متصل', colorClass: 'text-[#4b5563] font-bold' };
  }
}

export const api = {
  getOverview: () => request<PublicOverview>('/api/public/overview'),
  getBootstrapStatus: () => request<{ needsOwnerSetup: boolean; hasPasswordEnv: boolean }>('/api/auth/bootstrap-status'),
  claimAdmin: (payload: {
    username: string;
    email: string;
    displayName: string;
    password: string;
    telegramId?: string;
    phone?: string;
  }) => request<{ user: AuthUser }>('/api/auth/claim-admin', { method: 'POST', body: JSON.stringify(payload) }),
  register: (payload: {
    username: string;
    email: string;
    displayName: string;
    password: string;
    phone?: string;
  }) => request<{ user: AuthUser }>('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  sendRegisterOtp: (phone: string) =>
    request<{ ok: boolean; phone: string; message: string; expiresInSeconds: number }>(
      '/api/auth/register/send-otp',
      {
        method: 'POST',
        body: JSON.stringify({ phone }),
      },
    ),
  verifyRegisterOtp: (payload: { phone: string; code: string; password: string; displayName?: string }) =>
    request<{ ok: boolean; message: string; user: AuthUser }>('/api/auth/register/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (identifier: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    }),
  loginWithTelegramCode: (code: string) =>
    request<{ user: AuthUser }>('/api/auth/telegram-code', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => request<{ user: AuthUser; quota: QuotaSnapshot }>('/api/auth/me'),

  getClientDashboard: () => request<ClientDashboardData>('/api/client/dashboard'),
  markNotificationsRead: () => request<{ ok: boolean }>('/api/client/notifications/read', { method: 'POST' }),

  quickPair: (payload: { linkMethod: LinkMethod; pairingPhone?: string; displayName?: string; insultReplies: boolean; botNickname: string }) =>
    request<{ user: AuthUser; session: WhatsappSession }>('/api/sessions/quick-pair', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createSession: (payload: { label?: string; linkMethod?: LinkMethod; pairingPhone?: string }) =>
    request<{ session: WhatsappSession }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSessionLinkState: (id: string) => request<SessionLinkPayload>(`/api/sessions/${id}/qr`),
  getSessionSettings: (id: string) => request<SessionSettings>(`/api/sessions/${id}/settings`),
  updateSessionSettings: (id: string, payload: Partial<SessionSettings>) =>
    request<SessionSettings>(`/api/sessions/${id}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  reconnectSession: (id: string, payload?: { linkMethod?: LinkMethod; pairingPhone?: string }) =>
    request<{ session: WhatsappSession }>(`/api/sessions/${id}/reconnect`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  disconnectSession: (id: string) =>
    request<{ session: WhatsappSession }>(`/api/sessions/${id}/disconnect`, { method: 'POST' }),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),

  submitVipProof: (formData: FormData) =>
    request<{ payment: PaymentRequest }>('/api/payments/vip-proof', {
      method: 'POST',
      body: formData,
    }),

  getCommands: () => request<{ commands: CommandCatalogItem[] }>('/api/commands/catalog'),
  simulateCommand: (text: string, sessionId?: string | null) =>
    request<{
      handled: boolean;
      allowed: boolean;
      commandName: string | null;
      costType: string;
      reply: string;
      quotaSnapshot?: QuotaSnapshot;
    }>('/api/commands/simulate', {
      method: 'POST',
      body: JSON.stringify({ text, sessionId }),
    }),

  createTicket: (subject: string, message: string) =>
    request<{ ticket: unknown }>('/api/support/tickets', {
      method: 'POST',
      body: JSON.stringify({ subject, message }),
    }),

  // Admin APIs
  getAdminOverview: () =>
    request<{
      totals: Record<string, number>;
      usageSeries: Array<{ date: string; commands: number; images: number; videos: number }>;
      settings: PlatformSettings;
      telegram: TelegramStatus;
      aiConfigured: boolean;
    }>('/api/admin/overview'),
  getAdminPayments: (status = '') =>
    request<{ payments: PaymentRequest[] }>(
      `/api/admin/payments${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  approvePayment: (id: string) =>
    request<{ payment: PaymentRequest }>(`/api/admin/payments/${id}/approve`, { method: 'POST' }),
  rejectPayment: (id: string, reason: string) =>
    request<{ payment: PaymentRequest }>(`/api/admin/payments/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  cancelPayment: (id: string, reason: string) =>
    request<{ payment: PaymentRequest }>(`/api/admin/payments/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getAdminUsers: (q = '') =>
    request<{
      users: Array<
        AuthUser & {
          commandsUsedToday: number;
          commandsLimit: number | null;
          imagesUsedToday: number;
          videosUsedToday: number;
          sessionsTotal: number;
          sessionsConnected: number;
          maxSessions: number;
        }
      >;
    }>(`/api/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  updateUserQuota: (
    id: string,
    payload: {
      commandsUsedToday?: number;
      customCommandLimit?: number | null;
      customImageLimit?: number | null;
      customVideoLimit?: number | null;
      customMaxSessions?: number | null;
    },
  ) =>
    request<{ user: AuthUser }>(`/api/admin/users/${id}/quota`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  banUser: (id: string, reason: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${id}/ban`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  unbanUser: (id: string) => request<{ ok: boolean }>(`/api/admin/users/${id}/unban`, { method: 'POST' }),
  getAdminSessions: () => request<{ sessions: WhatsappSession[] }>('/api/admin/sessions'),
  updateSettings: (patch: Partial<PlatformSettings>) =>
    request<{ settings: PlatformSettings }>('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getAdminTelegram: () => request<{ telegram: TelegramStatus }>('/api/admin/telegram'),
  updateAdminTelegram: (payload: { botToken?: string; ownerId?: string }) =>
    request<{ telegram: TelegramStatus }>('/api/admin/telegram', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  toggleCommand: (name: string, isEnabled: boolean) =>
    request<{ ok: boolean }>(`/api/admin/commands/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: JSON.stringify({ isEnabled }),
    }),
  getDevelopers: () =>
    request<{
      developers: Array<{
        id: string;
        name: string;
        telegram_id: string | null;
        phone: string | null;
        role_label: string;
        is_active: number;
        created_at: number;
      }>;
    }>('/api/admin/developers'),
  addDeveloper: (payload: { name: string; telegramId?: string; phone?: string; roleLabel?: string }) =>
    request<{ ok: boolean }>('/api/admin/developers', { method: 'POST', body: JSON.stringify(payload) }),
  deleteDeveloper: (id: string) => request<{ ok: boolean }>(`/api/admin/developers/${id}`, { method: 'DELETE' }),
  broadcast: (title: string, message: string) =>
    request<{ ok: boolean; count: number }>('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ title, message }),
    }),
  getAdminTickets: () => request<{ tickets: Array<Record<string, unknown>> }>('/api/admin/tickets'),
  replyTicket: (id: string, reply: string) =>
    request<{ ok: boolean }>(`/api/admin/tickets/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ reply }),
    }),
  getAdminLogs: () =>
    request<{
      auditLogs: Array<Record<string, unknown>>;
      systemLogs: Array<Record<string, unknown>>;
      rateLimitEvents: Array<Record<string, unknown>>;
    }>('/api/admin/logs'),

  // Owner-only API snippet library
  getApiSnippets: () => request<{ snippets: Array<{ id: string; title: string; language: string; code: string; created_at: number; updated_at: number; active_shares: number }> }>('/api/admin/api-snippets'),
  createApiSnippet: (payload: { title: string; language: string; code: string }) =>
    request<{ id: string }>('/api/admin/api-snippets', { method: 'POST', body: JSON.stringify(payload) }),
  updateApiSnippet: (id: string, payload: { title?: string; language?: string; code?: string }) =>
    request<{ ok: boolean }>(`/api/admin/api-snippets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteApiSnippet: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/api-snippets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  shareApiSnippet: (id: string, payload: { visibility: 'public' | 'private'; recipientUsername?: string; expiresInDays?: number | null }) =>
    request<{ url: string; token: string; expiresAt: number | null }>(`/api/admin/api-snippets/${encodeURIComponent(id)}/share`, { method: 'POST', body: JSON.stringify(payload) }),
  getApiShares: () => request<{ shares: Array<{ id: string; snippet_id: string; visibility: string; recipient_username: string | null; expires_at: number | null; is_active: number; created_at: number; title: string }> }>('/api/admin/api-shares'),
  revokeApiShare: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/api-shares/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),

};
