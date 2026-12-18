import { getDb, type UserRow } from '../db.ts';

type TelegramTextSender = (telegramId: string, text: string) => Promise<void>;
type WhatsappUserSender = (userId: string, text: string) => Promise<void>;
type OwnerPaymentNotifier = (paymentId: string) => Promise<boolean>;

let telegramSender: TelegramTextSender | null = null;
let whatsappSender: WhatsappUserSender | null = null;
let ownerPaymentNotifier: OwnerPaymentNotifier | null = null;

export function registerTelegramSender(fn: TelegramTextSender): void {
  telegramSender = fn;
}

export function registerWhatsappSender(fn: WhatsappUserSender): void {
  whatsappSender = fn;
}

export function registerOwnerPaymentNotifier(fn: OwnerPaymentNotifier): void {
  ownerPaymentNotifier = fn;
}

export async function sendTelegramDirectText(telegramId: string, text: string): Promise<boolean> {
  if (!telegramSender || !telegramId) return false;
  try {
    await telegramSender(telegramId, text);
    return true;
  } catch {
    return false;
  }
}

export async function dispatchUserExternalMessage(userId: string, text: string): Promise<void> {
  const db = getDb();
  const user = db.prepare('SELECT id, telegram_id FROM users WHERE id = ?').get(userId) as
    | Pick<UserRow, 'id' | 'telegram_id'>
    | undefined;
  if (!user) return;

  if (user.telegram_id && telegramSender) {
    try {
      await telegramSender(user.telegram_id, text);
    } catch {
      // Best-effort delivery
    }
  }
  if (whatsappSender) {
    try {
      await whatsappSender(user.id, text);
    } catch {
      // Best-effort delivery
    }
  }
}

export async function notifyOwnerAboutPayment(paymentId: string): Promise<boolean> {
  if (!ownerPaymentNotifier) return false;
  try {
    return await ownerPaymentNotifier(paymentId);
  } catch {
    return false;
  }
}
