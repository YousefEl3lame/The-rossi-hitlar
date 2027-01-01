export type UserRole = 'client' | 'admin' | 'owner';
export type PlanType = 'free' | 'vip';
export type PaymentStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
export type LinkMethod = 'qr' | 'pairing';
export type SessionStatus =
  | 'initializing'
  | 'qr_ready'
  | 'pairing_ready'
  | 'connected'
  | 'disconnected'
  | 'logged_out'
  | 'error'
  | 'paused_plan';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: UserRole;
  telegramId: string | null;
  telegramUsername: string | null;
  phone: string | null;
  plan: PlanType;
  vipActivatedAt: number | null;
  vipExpiresAt: number | null;
  customCommandLimit: number | null;
  customImageLimit: number | null;
  customVideoLimit: number | null;
  customMaxSessions: number | null;
  isBanned: boolean;
  banReason: string | null;
  language: string;
  createdAt: number;
}

export interface QuotaSnapshot {
  userId: string;
  plan: PlanType;
  quotaDateCairo: string;
  commandsUsed: number;
  commandsLimit: number | null;
  commandsRemaining: number | null;
  commandsPercent: number;
  progressBar: string;
  imagesUsed: number;
  imagesLimit: number | null;
  imagesRemaining: number | null;
  videosUsed: number;
  videosLimit: number | null;
  videosRemaining: number | null;
  sessionsTotal: number;
  sessionsConnected: number;
  maxSessions: number;
  vipActivatedAt: number | null;
  vipExpiresAt: number | null;
  vipSupportPriority: boolean;
  vipAntiAbuseProtection: boolean;
  vipRateLimitPerMin: number;
  vipImageHourlyLimit: number;
  vipImageHourlyRemaining: number;
  vipVideoHourlyLimit: number;
  vipVideoHourlyRemaining: number;
  formattedMessage: string;
}

export interface SessionSettings {
  sleepMode: boolean;
  zarfGroupName: string;
  zarfGroupDescription: string;
  botNickname: string;
  insultReplies: boolean;
}

export interface WhatsappSession {
  id: string;
  userId: string;
  label: string;
  linkMethod: LinkMethod;
  pairingPhone: string | null;
  pairingCode: string | null;
  pairingCodeAt: number | null;
  connectedPhone: string | null;
  connectedPhoneDisplay: string;
  status: SessionStatus;
  welcomeSent: boolean;
  lastError: string | null;
  lastQrAt: number | null;
  connectedAt: number | null;
  disconnectedAt: number | null;
  createdAt: number;
  updatedAt: number;
  ownerName?: string;
  ownerUsername?: string;
  ownerPlan?: string;
}

export interface SessionLinkPayload {
  id: string;
  status: SessionStatus;
  linkMethod: LinkMethod;
  pairingPhone: string | null;
  pairingCode: string | null;
  pairingCodeAt: number | null;
  qrDataUrl: string | null;
  lastQrAt: number | null;
  connectedPhone: string;
  lastError: string | null;
}

export interface PaymentRequest {
  id: string;
  order_code: string;
  user_id: string;
  amount_egp: number;
  payment_method: string;
  receiver_number: string;
  sender_phone: string | null;
  whatsapp_number: string | null;
  proof_filename: string;
  proof_mime: string;
  source: 'web' | 'telegram' | 'whatsapp';
  status: PaymentStatus;
  duration_days: number;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_via: 'web' | 'telegram' | null;
  reviewed_at: number | null;
  activated_at: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
  display_name?: string;
  username?: string;
  email?: string;
  user_phone?: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  is_read: number;
  created_at: number;
}

export interface SupportTicket {
  id: string;
  user_id: string;
  subject: string;
  message: string;
  priority: 'normal' | 'vip';
  status: 'open' | 'answered' | 'closed';
  admin_reply: string | null;
  source: string;
  created_at: number;
  updated_at: number;
  display_name?: string;
  username?: string;
  plan?: string;
}

export interface PlatformSettings {
  vipPriceEgp: number;
  vipDurationDays: number;
  vipCommandLimit: 'UNLIMITED';
  vipMaxWhatsappSessions: number;
  vipSupportPriority: boolean;
  vipAntiAbuseProtection: boolean;
  vipAutoRenew: boolean;
  vipRateLimitPerMin: number;
  vipImagePerHourGuard: number;
  vipVideoPerHourGuard: number;
  freeDailyCommandLimit: number;
  freeDailyImageLimit: number;
  freeDailyVideoLimit: number;
  freeMaxWhatsappSessions: number;
  vodafoneCashNumber: string;
  ownerContactPhone: string;
  telegramOwnerPhones: string[];
  telegramOwnerIds: string[];
  whatsappOwnerPhones: string[];
  allowDuplicatePhoneAcrossAccounts: boolean;
}

export interface TelegramStatus {
  configured: boolean;
  ownerConfigured: boolean;
  ownerId: string | null;
  tokenSource: 'env' | 'db' | 'none';
  state: 'unconfigured' | 'running_polling' | 'running_webhook' | 'error';
  username: string | null;
  mode: 'polling' | 'webhook';
  lastError: string | null;
}

export interface CommandCatalogItem {
  name: string;
  aliases: string[];
  category: string;
  description: string;
  costType: 'none' | 'command' | 'image' | 'video';
  requiresOwner?: boolean;
  requiresGroupAdmin?: boolean;
  usage: string;
  isEnabled: boolean;
  usageCount: number;
}

export interface PublicOverview {
  brandName: string;
  brandPlain: string;
  developers: string[];
  telegram: TelegramStatus;
  aiConfigured: boolean;
  needsOwnerSetup: boolean;
  freePlan: {
    dailyCommands: number;
    dailyImages: number;
    dailyVideos: number;
    maxWhatsappSessions: number;
  };
  vipPlan: {
    priceEgp: number;
    durationDays: number;
    commandLimit: 'UNLIMITED';
    maxWhatsappSessions: number;
    supportPriority: boolean;
    antiAbuseProtection: boolean;
    autoRenew: boolean;
    paymentMethod: string;
    vodafoneCashNumber: string;
  };
  ownerContactPhone: string;
  totalCommands: number;
  categories: Array<{ name: string; count: number }>;
}

export interface ClientDashboardData {
  user: AuthUser;
  quota: QuotaSnapshot;
  sessions: WhatsappSession[];
  payments: PaymentRequest[];
  notifications: NotificationItem[];
  tickets: SupportTicket[];
  telegram: TelegramStatus;
  vipOffer: {
    priceEgp: number;
    durationDays: number;
    maxWhatsappSessions: number;
    vodafoneCashNumber: string;
    ownerContactPhone: string;
    supportPriority: boolean;
    autoRenew: boolean;
  };
}
