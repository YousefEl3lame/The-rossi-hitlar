import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getEnvConfig } from './config.ts';

let dbInstance: Database.Database | null = null;
let activeDbPath: string | null = null;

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

export interface UserRow {
  id: string;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  telegram_id: string | null;
  telegram_username: string | null;
  phone: string | null;
  plan: PlanType;
  vip_activated_at: number | null;
  vip_expires_at: number | null;
  custom_command_limit: number | null;
  custom_image_limit: number | null;
  custom_video_limit: number | null;
  custom_max_sessions: number | null;
  is_banned: number;
  ban_reason: string | null;
  language: string;
  created_at: number;
  updated_at: number;
}

export interface WhatsappSessionRow {
  id: string;
  user_id: string;
  label: string;
  link_method: LinkMethod;
  pairing_phone: string | null;
  pairing_code: string | null;
  pairing_code_at: number | null;
  connected_phone: string | null;
  status: SessionStatus;
  welcome_sent: number;
  auth_meta_encrypted: string | null;
  last_qr: string | null;
  last_qr_at: number | null;
  last_error: string | null;
  connected_at: number | null;
  disconnected_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface PaymentRequestRow {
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
  telegram_message_id: number | null;
  telegram_chat_id: string | null;
  reviewed_by: string | null;
  reviewed_via: 'web' | 'telegram' | null;
  reviewed_at: number | null;
  activated_at: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('client', 'admin', 'owner')),
  telegram_id TEXT UNIQUE,
  telegram_username TEXT,
  phone TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'vip')),
  vip_activated_at INTEGER,
  vip_expires_at INTEGER,
  custom_command_limit INTEGER,
  custom_image_limit INTEGER,
  custom_video_limit INTEGER,
  custom_max_sessions INTEGER,
  is_banned INTEGER NOT NULL DEFAULT 0,
  ban_reason TEXT,
  language TEXT NOT NULL DEFAULT 'ar',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_address TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE IF NOT EXISTS telegram_login_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS phone_otp_codes (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  last_sent_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS developers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  telegram_id TEXT UNIQUE,
  phone TEXT,
  role_label TEXT NOT NULL DEFAULT 'مطور',
  is_active INTEGER NOT NULL DEFAULT 1,
  added_by TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  link_method TEXT NOT NULL DEFAULT 'qr' CHECK (link_method IN ('qr', 'pairing')),
  pairing_phone TEXT,
  pairing_code TEXT,
  pairing_code_at INTEGER,
  connected_phone TEXT,
  status TEXT NOT NULL DEFAULT 'initializing',
  welcome_sent INTEGER NOT NULL DEFAULT 0,
  auth_meta_encrypted TEXT,
  last_qr TEXT,
  last_qr_at INTEGER,
  last_error TEXT,
  connected_at INTEGER,
  disconnected_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_sessions_user ON whatsapp_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_wa_sessions_phone ON whatsapp_sessions(connected_phone);

CREATE TABLE IF NOT EXISTS session_settings (
  session_id TEXT PRIMARY KEY REFERENCES whatsapp_sessions(id) ON DELETE CASCADE,
  auto_react INTEGER NOT NULL DEFAULT 0,
  auto_view_status INTEGER NOT NULL DEFAULT 0,
  anti_call INTEGER NOT NULL DEFAULT 0,
  auto_typing INTEGER NOT NULL DEFAULT 0,
  auto_join INTEGER NOT NULL DEFAULT 0,
  bot_mode TEXT NOT NULL DEFAULT 'public' CHECK (bot_mode IN ('public', 'private')),
  sleep_mode INTEGER NOT NULL DEFAULT 0,
  zarf_group_name TEXT NOT NULL DEFAULT '',
  zarf_group_description TEXT NOT NULL DEFAULT '',
  bot_nickname TEXT NOT NULL DEFAULT '',
  profanity_replies INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  zarf_group_name TEXT NOT NULL DEFAULT '',
  zarf_group_description TEXT NOT NULL DEFAULT '',
  bot_nickname TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_quotas (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quota_date TEXT NOT NULL,
  commands_used INTEGER NOT NULL DEFAULT 0,
  images_used INTEGER NOT NULL DEFAULT 0,
  videos_used INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, quota_date)
);
CREATE INDEX IF NOT EXISTS idx_daily_quotas_date ON daily_quotas(quota_date);

CREATE TABLE IF NOT EXISTS payment_requests (
  id TEXT PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_egp INTEGER NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'Vodafone Cash',
  receiver_number TEXT NOT NULL,
  sender_phone TEXT,
  whatsapp_number TEXT,
  proof_filename TEXT NOT NULL,
  proof_mime TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'telegram', 'whatsapp')),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
  duration_days INTEGER NOT NULL DEFAULT 30,
  rejection_reason TEXT,
  telegram_message_id INTEGER,
  telegram_chat_id TEXT,
  reviewed_by TEXT,
  reviewed_via TEXT CHECK (reviewed_via IS NULL OR reviewed_via IN ('web', 'telegram')),
  reviewed_at INTEGER,
  activated_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payment_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payment_requests(status);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'info',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'web',
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS system_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_system_logs_created ON system_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  bucket TEXT NOT NULL,
  scope TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_events_created ON rate_limit_events(created_at DESC);

CREATE TABLE IF NOT EXISTS command_registry (
  name TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  usage_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_anti_delete_subscriptions (
  session_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  user_jid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, group_jid, user_jid)
);
CREATE INDEX IF NOT EXISTS idx_wa_anti_delete_group
  ON whatsapp_anti_delete_subscriptions (session_id, group_jid);

CREATE TABLE IF NOT EXISTS group_settings (
  group_jid TEXT PRIMARY KEY,
  welcome_enabled INTEGER NOT NULL DEFAULT 0,
  welcome_text TEXT,
  warn_limit INTEGER NOT NULL DEFAULT 3,
  warn_action TEXT NOT NULL DEFAULT 'kick' CHECK (warn_action IN ('kick', 'mute', 'warn')),
  link_protection INTEGER NOT NULL DEFAULT 0,
  is_locked INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_session_nicknames (
  source_session_id TEXT NOT NULL REFERENCES whatsapp_sessions(id) ON DELETE CASCADE,
  target_session_id TEXT NOT NULL REFERENCES whatsapp_sessions(id) ON DELETE CASCADE,
  chat_jid TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source_session_id, chat_jid)
);
CREATE INDEX IF NOT EXISTS idx_pending_session_nicknames_expiry
  ON pending_session_nicknames (expires_at);

CREATE TABLE IF NOT EXISTS whatsapp_group_mutes (
  group_jid TEXT NOT NULL,
  member_jid TEXT NOT NULL,
  muted_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_jid)
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_group_mutes_member ON whatsapp_group_mutes(member_jid);

CREATE TABLE IF NOT EXISTS group_warnings (
  group_jid TEXT NOT NULL,
  member_jid TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  last_reason TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_jid)
);

CREATE TABLE IF NOT EXISTS rpg_players (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  hero_name TEXT NOT NULL,
  hero_class TEXT NOT NULL DEFAULT 'فارس مبتدئ',
  level INTEGER NOT NULL DEFAULT 1,
  xp INTEGER NOT NULL DEFAULT 0,
  hp INTEGER NOT NULL DEFAULT 100,
  max_hp INTEGER NOT NULL DEFAULT 100,
  gold INTEGER NOT NULL DEFAULT 100,
  ore INTEGER NOT NULL DEFAULT 0,
  fish INTEGER NOT NULL DEFAULT 0,
  wood INTEGER NOT NULL DEFAULT 0,
  weapon TEXT NOT NULL DEFAULT 'سيف خشبي',
  armor TEXT NOT NULL DEFAULT 'درع جلدي',
  companion TEXT,
  clan TEXT,
  inventory_json TEXT NOT NULL DEFAULT '[]',
  last_daily_at INTEGER,
  last_weekly_at INTEGER,
  wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS game_scores (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  points INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS game_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_type TEXT NOT NULL,
  state_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  is_done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS capsules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'vip')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  admin_reply TEXT,
  source TEXT NOT NULL DEFAULT 'web',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS economy_accounts (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'عضو',
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  total_earned INTEGER NOT NULL DEFAULT 0 CHECK (total_earned >= 0),
  total_spent INTEGER NOT NULL DEFAULT 0 CHECK (total_spent >= 0),
  daily_claims INTEGER NOT NULL DEFAULT 0,
  weekly_claims INTEGER NOT NULL DEFAULT 0,
  work_count INTEGER NOT NULL DEFAULT 0,
  invest_count INTEGER NOT NULL DEFAULT 0,
  games_played INTEGER NOT NULL DEFAULT 0,
  games_won INTEGER NOT NULL DEFAULT 0,
  transfers_count INTEGER NOT NULL DEFAULT 0,
  purchases_count INTEGER NOT NULL DEFAULT 0,
  gifts_count INTEGER NOT NULL DEFAULT 0,
  boxes_opened INTEGER NOT NULL DEFAULT 0,
  streak_days INTEGER NOT NULL DEFAULT 0,
  last_daily_at INTEGER,
  last_weekly_at INTEGER,
  last_work_at INTEGER,
  last_invest_at INTEGER,
  last_dice_at INTEGER,
  last_guess_at INTEGER,
  last_box_at INTEGER,
  guess_secret INTEGER,
  guess_attempts INTEGER NOT NULL DEFAULT 0,
  missions_claimed_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id)
);

CREATE INDEX IF NOT EXISTS idx_economy_accounts_rank
  ON economy_accounts (group_jid, balance DESC, xp DESC, updated_at ASC);

CREATE TABLE IF NOT EXISTS economy_inventories (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id, item_id)
);

CREATE TABLE IF NOT EXISTS economy_transactions (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  tx_type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  counterparty_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_economy_tx_member
  ON economy_transactions (group_jid, member_id, created_at DESC);

CREATE TABLE IF NOT EXISTS economy_achievements (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  achievement_key TEXT NOT NULL,
  unlocked_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id, achievement_key)
);

CREATE TABLE IF NOT EXISTS group_activity (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'عضو',
  date_key TEXT NOT NULL,
  hour_of_day INTEGER NOT NULL CHECK (hour_of_day >= 0 AND hour_of_day <= 23),
  message_count INTEGER NOT NULL DEFAULT 0,
  media_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id, date_key, hour_of_day)
);

CREATE INDEX IF NOT EXISTS idx_group_activity_date
  ON group_activity (group_jid, date_key, message_count DESC);

CREATE TABLE IF NOT EXISTS group_activity_seen (
  group_jid TEXT NOT NULL,
  msg_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, msg_id)
);

CREATE TABLE IF NOT EXISTS user_profiles (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'عضو',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  total_messages INTEGER NOT NULL DEFAULT 0,
  total_media INTEGER NOT NULL DEFAULT 0,
  games_played INTEGER NOT NULL DEFAULT 0,
  games_won INTEGER NOT NULL DEFAULT 0,
  battles_won INTEGER NOT NULL DEFAULT 0,
  battles_lost INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id)
);

CREATE TABLE IF NOT EXISTS user_xp (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'عضو',
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  rank_title TEXT NOT NULL DEFAULT 'مبتدئ',
  last_xp_msg_id TEXT,
  last_xp_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id)
);

CREATE INDEX IF NOT EXISTS idx_user_xp_group_rank
  ON user_xp (group_jid, xp DESC, level DESC);

CREATE INDEX IF NOT EXISTS idx_user_xp_global
  ON user_xp (member_id, xp DESC);

CREATE TABLE IF NOT EXISTS user_achievements (
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  achievement_key TEXT NOT NULL,
  title TEXT NOT NULL,
  unlocked_at INTEGER NOT NULL,
  PRIMARY KEY (group_jid, member_id, achievement_key)
);

CREATE TABLE IF NOT EXISTS battle_matches (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  challenger_id TEXT NOT NULL,
  challenger_name TEXT NOT NULL,
  opponent_id TEXT NOT NULL,
  opponent_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'rejected', 'expired')),
  challenger_hp INTEGER NOT NULL DEFAULT 100,
  opponent_hp INTEGER NOT NULL DEFAULT 100,
  turn_number INTEGER NOT NULL DEFAULT 0,
  log_json TEXT NOT NULL DEFAULT '[]',
  winner_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_battle_matches_group
  ON battle_matches (group_jid, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS battle_history (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  winner_id TEXT NOT NULL,
  loser_id TEXT NOT NULL,
  winner_name TEXT NOT NULL,
  loser_name TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  xp_awarded INTEGER NOT NULL,
  finished_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mafia_games (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  host_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('lobby', 'night', 'day', 'finished')),
  round INTEGER NOT NULL DEFAULT 0,
  phase_ends_at INTEGER,
  night_target TEXT,
  doctor_save TEXT,
  investigate_target TEXT,
  votes_json TEXT NOT NULL DEFAULT '{}',
  log_json TEXT NOT NULL DEFAULT '[]',
  winner_team TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mafia_games_group
  ON mafia_games (group_jid, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS mafia_players (
  game_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT CHECK (role IN ('mafia', 'citizen', 'doctor', 'detective')),
  is_alive INTEGER NOT NULL DEFAULT 1,
  dm_sent INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, member_id),
  FOREIGN KEY (game_id) REFERENCES mafia_games(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS treasure_games (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  host_id TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  status TEXT NOT NULL CHECK (status IN ('active', 'finished')),
  stage INTEGER NOT NULL DEFAULT 1,
  riddle_json TEXT NOT NULL,
  hints_shown INTEGER NOT NULL DEFAULT 0,
  reward_xp INTEGER NOT NULL DEFAULT 100,
  reward_coins INTEGER NOT NULL DEFAULT 300,
  winner_id TEXT,
  winner_name TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_treasure_games_group
  ON treasure_games (group_jid, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS treasure_progress (
  game_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  solved INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, member_id),
  FOREIGN KEY (game_id) REFERENCES treasure_games(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS personality_results (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  member_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  archetype_key TEXT NOT NULL,
  archetype_title TEXT NOT NULL,
  scores_json TEXT NOT NULL,
  traits_json TEXT NOT NULL,
  shared_in_group INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_personality_member
  ON personality_results (group_jid, member_id, created_at DESC);

CREATE TABLE IF NOT EXISTS auction_rooms (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  item_name TEXT NOT NULL,
  starting_price INTEGER NOT NULL CHECK (starting_price > 0),
  current_price INTEGER NOT NULL CHECK (current_price > 0),
  highest_bidder_id TEXT,
  highest_bidder_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'finished', 'cancelled')),
  ends_at INTEGER NOT NULL,
  settled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auction_rooms_group
  ON auction_rooms (group_jid, status, ends_at ASC);

CREATE TABLE IF NOT EXISTS auction_bids (
  id TEXT PRIMARY KEY,
  auction_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  bidder_id TEXT NOT NULL,
  bidder_name TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (auction_id) REFERENCES auction_rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_auction_bids_auction
  ON auction_bids (auction_id, amount DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS scenario_history (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  genre TEXT NOT NULL,
  participants_json TEXT NOT NULL,
  story_text TEXT NOT NULL,
  used_ai INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scenario_group
  ON scenario_history (group_jid, created_at DESC);

CREATE TABLE IF NOT EXISTS api_snippets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'javascript',
  code TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_snippet_shares (
  id TEXT PRIMARY KEY,
  snippet_id TEXT NOT NULL REFERENCES api_snippets(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  recipient_username TEXT,
  expires_at INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_snippet_shares_snippet ON api_snippet_shares(snippet_id);

`;

function ensureWhatsappSessionColumns(db: Database.Database): void {
  const cols = db.prepare(`PRAGMA table_info(whatsapp_sessions)`).all() as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  const migrations: Array<[string, string]> = [
    ['link_method', `ALTER TABLE whatsapp_sessions ADD COLUMN link_method TEXT NOT NULL DEFAULT 'qr'`],
    ['pairing_phone', `ALTER TABLE whatsapp_sessions ADD COLUMN pairing_phone TEXT`],
    ['pairing_code', `ALTER TABLE whatsapp_sessions ADD COLUMN pairing_code TEXT`],
    ['pairing_code_at', `ALTER TABLE whatsapp_sessions ADD COLUMN pairing_code_at INTEGER`],
  ];
  for (const [col, sql] of migrations) {
    if (!existing.has(col)) db.exec(sql);
  }
}

function ensureSessionSettingsColumns(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    zarf_group_name TEXT NOT NULL DEFAULT '',
    zarf_group_description TEXT NOT NULL DEFAULT '',
    bot_nickname TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`);
  const cols = db.prepare(`PRAGMA table_info(session_settings)`).all() as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  const migrations: Array<[string, string]> = [
    ['sleep_mode', `ALTER TABLE session_settings ADD COLUMN sleep_mode INTEGER NOT NULL DEFAULT 0`],
    ['zarf_group_name', `ALTER TABLE session_settings ADD COLUMN zarf_group_name TEXT NOT NULL DEFAULT ''`],
    ['zarf_group_description', `ALTER TABLE session_settings ADD COLUMN zarf_group_description TEXT NOT NULL DEFAULT ''`],
    ['bot_nickname', `ALTER TABLE session_settings ADD COLUMN bot_nickname TEXT NOT NULL DEFAULT ''`],
    ['profanity_replies', `ALTER TABLE session_settings ADD COLUMN profanity_replies INTEGER NOT NULL DEFAULT 0`],
  ];
  for (const [col, sql] of migrations) {
    if (!existing.has(col)) db.exec(sql);
  }
}

export function initDatabase(overridePath?: string): Database.Database {
  const cfg = getEnvConfig();
  const targetPath = overridePath ? path.resolve(overridePath) : cfg.dbPath;

  if (dbInstance && activeDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.mkdirSync(cfg.uploadsDir, { recursive: true });
  fs.mkdirSync(cfg.waSessionsDir, { recursive: true });

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA_SQL);
  ensureWhatsappSessionColumns(db);
  ensureSessionSettingsColumns(db);

  const now = Date.now();
  const seedSetting = db.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)',
  );

  const defaults: Array<[string, string]> = [
    ['vip_price_egp', String(cfg.defaults.vipPriceEgp)],
    ['vip_duration_days', String(cfg.defaults.vipDurationDays)],
    ['vip_command_limit', cfg.defaults.vipCommandLimit],
    ['vip_max_whatsapp_sessions', String(cfg.defaults.vipMaxWhatsappSessions)],
    ['vip_support_priority', String(cfg.defaults.vipSupportPriority)],
    ['vip_anti_abuse_protection', String(cfg.defaults.vipAntiAbuseProtection)],
    ['vip_auto_renew', String(cfg.defaults.vipAutoRenew)],
    ['vip_rate_limit_per_min', String(cfg.defaults.vipRateLimitPerMin)],
    ['vip_image_per_hour_guard', String(cfg.defaults.vipImagePerHourGuard)],
    ['vip_video_per_hour_guard', String(cfg.defaults.vipVideoPerHourGuard)],
    ['free_daily_command_limit', String(cfg.defaults.freeDailyCommandLimit)],
    ['free_daily_image_limit', String(cfg.defaults.freeDailyImageLimit)],
    ['free_daily_video_limit', String(cfg.defaults.freeDailyVideoLimit)],
    ['free_max_whatsapp_sessions', String(cfg.defaults.freeMaxWhatsappSessions)],
    ['vodafone_cash_number', cfg.vodafoneCashNumber],
    ['owner_contact_phone', cfg.ownerContactPhone],
    ['telegram_owner_phones', cfg.telegramOwnerPhones.join(',')],
    ['telegram_owner_ids', cfg.telegramOwnerIds.join(',')],
    ['whatsapp_owner_phones', cfg.whatsappOwnerPhones.join(',')],
    ['allow_duplicate_phone_across_accounts', 'false'],
  ];

  db.transaction(() => {
    for (const [key, value] of defaults) {
      seedSetting.run(key, value, now);
    }
    const devCount = (db.prepare('SELECT COUNT(*) as c FROM developers').get() as { c: number }).c;
    if (devCount === 0) {
      const insertDev = db.prepare(
        `INSERT OR IGNORE INTO developers (id, name, telegram_id, phone, role_label, is_active, added_by, created_at)
         VALUES (?, ?, ?, ?, ?, 1, 'system', ?)`,
      );
      insertDev.run(
        'dev_yousef',
        'يوسف بيه',
        cfg.telegramOwnerId || cfg.telegramOwnerIds[0] || null,
        cfg.ownerContactPhone,
        'المطور المؤسس',
        now,
      );
      insertDev.run('dev_motaz', 'معتز بيه', cfg.telegramOwnerIds[1] || cfg.telegramOwnerIds[0] || null, null, 'المطور المؤسس', now);
    } else {
      if (cfg.telegramOwnerIds[0]) {
        db.prepare(
          `UPDATE developers SET telegram_id = COALESCE(NULLIF(telegram_id, ''), ?) WHERE id = 'dev_yousef'`,
        ).run(cfg.telegramOwnerIds[0]);
      }
      if (cfg.telegramOwnerIds[1]) {
        db.prepare(
          `UPDATE developers SET telegram_id = COALESCE(NULLIF(telegram_id, ''), ?) WHERE id = 'dev_motaz'`,
        ).run(cfg.telegramOwnerIds[1]);
      }
    }
  })();

  dbInstance = db;
  activeDbPath = targetPath;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function checkpointDatabase(): void {
  if (!dbInstance) return;
  try {
    dbInstance.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // ignore checkpoint errors during shutdown
  }
}

export function closeDatabase(): void {
  if (dbInstance) {
    checkpointDatabase();
    dbInstance.close();
    dbInstance = null;
    activeDbPath = null;
  }
}

export function writeAuditLog(params: {
  actorId?: string | null;
  actorLabel: string;
  channel?: 'web' | 'telegram' | 'whatsapp' | 'system';
  action: string;
  targetType?: string;
  targetId?: string;
  details?: Record<string, unknown>;
  nowMs?: number;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (actor_id, actor_label, channel, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.actorId ?? null,
    params.actorLabel,
    params.channel ?? 'web',
    params.action,
    params.targetType ?? null,
    params.targetId ?? null,
    params.details ? JSON.stringify(params.details) : null,
    params.nowMs ?? Date.now(),
  );
}

export function writeSystemLog(
  level: 'info' | 'warn' | 'error',
  source: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO system_logs (level, source, message, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(level, source, message, meta ? JSON.stringify(meta) : null, Date.now());
  } catch {
    // ignore logger errors
  }
}

export function createNotification(
  userId: string,
  title: string,
  body: string,
  kind: 'info' | 'success' | 'warning' | 'error' = 'info',
  nowMs: number = Date.now(),
): void {
  const db = getDb();
  const id = `ntf_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    `INSERT INTO notifications (id, user_id, title, body, kind, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
  ).run(id, userId, title, body, kind, nowMs);
}
