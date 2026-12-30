import crypto from "node:crypto";

export function initAuthTables(db: any) {
  try {
    db.exec(`ALTER TABLE users ADD COLUMN password_hash TEXT;`);
  } catch {
    // العمود موجود بالفعل أو جدول users مش موجود في النسخة دي
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      phone TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      is_verified INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otp_codes (
      id TEXT PRIMARY KEY,
      phone TEXT NOT NULL,
      purpose TEXT NOT NULL, -- 'register' | 'reset'
      code_hash TEXT NOT NULL,
      pending_password_hash TEXT,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      phone TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function hashOtp(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

export function generateOtp(): string {
  return String(crypto.randomInt(100000, 999999));
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function sendOtpToOwner(
  sock: any,
  ownerPhone: string,
  payload: { phone: string; purpose: "register" | "reset"; code: string }
) {
  const jid = `${ownerPhone.replace(/\D/g, "")}@s.whatsapp.net`;
  const title =
    payload.purpose === "register"
      ? "🔐 كود تفعيل حساب جديد"
      : "♻️ كود استعادة كلمة السر";

  await sock.sendMessage(jid, {
    text: `${title}\n📱 الرقم: ${payload.phone}\n🔢 الكود: *${payload.code}*\n⏳ صالح لمدة 5 دقائق.`,
  });
}
