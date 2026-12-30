import crypto from "node:crypto";
import {
  initAuthTables,
  hashPassword,
  verifyPassword,
  hashOtp,
  generateOtp,
  generateSessionToken,
  hashToken,
  sendOtpToOwner,
} from "./auth.js";

const DEFAULT_OWNER_PHONES = ["201140554100", "201123785198"];
const SESSION_COOKIE = "rh_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 يوم
const OTP_TTL_MS = 1000 * 60 * 5; // 5 دقائق

function normalizePhone(raw: unknown): string {
  return String(raw ?? "").replace(/\D/g, "");
}

function getOwnerPhones(): string[] {
  const fromEnv = (process.env.WHATSAPP_OWNER_PHONES || process.env.OWNER_PHONES || "")
    .split(",")
    .map((p) => {
      const digits = normalizePhone(p);
      if (digits.startsWith("01") && digits.length === 11) return `20${digits.slice(1)}`;
      if (digits.startsWith("00")) return digits.slice(2);
      return digits;
    })
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_OWNER_PHONES;
}

function getCookie(req: any, name: string): string | null {
  const header = req.headers?.cookie;
  if (!header) return null;
  for (const part of String(header).split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

function setSessionCookie(res: any, token: string) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`
  );
}

function clearSessionCookie(res: any) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`
  );
}

async function dispatchOtpToOwners(
  sock: any,
  payload: { phone: string; purpose: "register" | "reset"; code: string }
) {
  const owners = getOwnerPhones();
  const results = await Promise.allSettled(
    owners.map((ownerPhone) => sendOtpToOwner(sock, ownerPhone, payload))
  );
  const delivered = results.some((r) => r.status === "fulfilled");
  if (!delivered) {
    throw new Error("Failed to deliver OTP to any owner number");
  }
}

export function registerAuthRoutes(app: any, db: any, getSock: any) {
  initAuthTables(db);

  function createSession(res: any, phone: string) {
    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    const now = Date.now();
    db.prepare(
      `INSERT INTO auth_sessions (token_hash, phone, expires_at, created_at) VALUES (?, ?, ?, ?)`
    ).run(tokenHash, phone, now + SESSION_TTL_MS, now);
    setSessionCookie(res, token);
  }

  // 1) التحقق من الجلسة الحالية
  app.get("/api/auth/me", (req: any, res: any) => {
    const token = getCookie(req, SESSION_COOKIE);
    if (!token) return res.status(401).json({ authenticated: false });

    const row = db
      .prepare(`SELECT phone, expires_at FROM auth_sessions WHERE token_hash = ?`)
      .get(hashToken(token)) as { phone: string; expires_at: number } | undefined;

    if (!row || row.expires_at < Date.now()) {
      clearSessionCookie(res);
      return res.status(401).json({ authenticated: false });
    }

    return res.json({ authenticated: true, phone: row.phone });
  });

  // 2) تسجيل الخروج
  app.post("/api/auth/logout", (req: any, res: any) => {
    const token = getCookie(req, SESSION_COOKIE);
    if (token) {
      db.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`).run(
        hashToken(token)
      );
    }
    clearSessionCookie(res);
    return res.json({ ok: true });
  });

  // 3) طلب إنشاء حساب + إرسال كود لخاص المالكين
  app.post("/api/auth/register/request", async (req: any, res: any) => {
    try {
      const phone = normalizePhone(req.body?.phone);
      const password = String(req.body?.password ?? "");

      if (phone.length < 8) {
        return res.status(400).json({ message: "اكتب رقم هاتف صحيح." });
      }
      if (password.length < 4) {
        return res.status(400).json({ message: "كلمة السر لازم تكون 4 حروف على الأقل." });
      }

      const existing = db
        .prepare(`SELECT is_verified FROM auth_users WHERE phone = ?`)
        .get(phone) as { is_verified: number } | undefined;

      if (existing && existing.is_verified === 1) {
        return res.status(409).json({ message: "الحساب موجود بالفعل، سجل دخول." });
      }

      const sock = typeof getSock === "function" ? getSock() : getSock;
      if (!sock) {
        return res.status(503).json({ message: "البوت غير متصل حالياً، حاول بعد ثوانٍ." });
      }

      const code = generateOtp();
      const now = Date.now();
      const pendingPasswordHash = hashPassword(password);

      db.prepare(
        `INSERT INTO otp_codes (id, phone, purpose, code_hash, pending_password_hash, expires_at, attempts, used, created_at)
         VALUES (?, ?, 'register', ?, ?, ?, 0, 0, ?)`
      ).run(
        crypto.randomUUID(),
        phone,
        hashOtp(code),
        pendingPasswordHash,
        now + OTP_TTL_MS,
        now
      );

      await dispatchOtpToOwners(sock, { phone, purpose: "register", code });
      return res.json({ ok: true, message: "تم إرسال الكود لخاص المالك، خده منه واكتبه هنا." });
    } catch (err) {
      console.error("register/request error:", err);
      return res.status(500).json({ message: "فشل إرسال الكود، تأكد إن البوت متصل." });
    }
  });

  // 4) تأكيد كود التفعيل وإنشاء الحساب مرة واحدة
  app.post("/api/auth/register/verify", (req: any, res: any) => {
    const phone = normalizePhone(req.body?.phone);
    const code = String(req.body?.code ?? "").trim();

    const row = db
      .prepare(
        `SELECT * FROM otp_codes
         WHERE phone = ? AND purpose = 'register' AND used = 0
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(phone) as any;

    if (!row || row.expires_at < Date.now()) {
      return res.status(400).json({ message: "الكود منتهي الصلاحية، اطلب كود جديد." });
    }
    if (row.attempts >= 5) {
      return res.status(429).json({ message: "عدد المحاولات خلص، اطلب كود جديد." });
    }
    if (row.code_hash !== hashOtp(code)) {
      db.prepare(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?`).run(row.id);
      return res.status(400).json({ message: "الكود غير صحيح." });
    }

    const now = Date.now();
    db.prepare(`UPDATE otp_codes SET used = 1 WHERE id = ?`).run(row.id);
    db.prepare(
      `INSERT INTO auth_users (phone, password_hash, is_verified, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(phone) DO UPDATE SET
         password_hash = excluded.password_hash,
         is_verified = 1,
         updated_at = excluded.updated_at`
    ).run(phone, row.pending_password_hash, now, now);

    createSession(res, phone);
    return res.json({ ok: true, phone });
  });

  // 5) تسجيل الدخول العادي
  app.post("/api/auth/login", (req: any, res: any) => {
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password ?? "");

    const user = db
      .prepare(`SELECT phone, password_hash, is_verified FROM auth_users WHERE phone = ?`)
      .get(phone) as { phone: string; password_hash: string; is_verified: number } | undefined;

    if (!user || user.is_verified !== 1 || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ message: "رقم الهاتف أو كلمة السر غير صحيحة." });
    }

    createSession(res, phone);
    return res.json({ ok: true, phone });
  });

  // 6) هل نسيت كلمة السر؟ — طلب كود لخاص المالكين
  app.post("/api/auth/forgot/request", async (req: any, res: any) => {
    try {
      const phone = normalizePhone(req.body?.phone);
      if (phone.length < 8) {
        return res.status(400).json({ message: "اكتب رقم الهاتف الأول." });
      }

      const user = db
        .prepare(`SELECT is_verified FROM auth_users WHERE phone = ?`)
        .get(phone) as { is_verified: number } | undefined;

      if (!user || user.is_verified !== 1) {
        return res.status(404).json({ message: "مفيش حساب مسجل بالرقم ده." });
      }

      const sock = typeof getSock === "function" ? getSock() : getSock;
      if (!sock) {
        return res.status(503).json({ message: "البوت غير متصل حالياً، حاول بعد ثوانٍ." });
      }

      const code = generateOtp();
      const now = Date.now();
      db.prepare(
        `INSERT INTO otp_codes (id, phone, purpose, code_hash, pending_password_hash, expires_at, attempts, used, created_at)
         VALUES (?, ?, 'reset', ?, NULL, ?, 0, 0, ?)`
      ).run(crypto.randomUUID(), phone, hashOtp(code), now + OTP_TTL_MS, now);

      await dispatchOtpToOwners(sock, { phone, purpose: "reset", code });
      return res.json({ ok: true, message: "تم إرسال كود الاستعادة لخاص المالك." });
    } catch (err) {
      console.error("forgot/request error:", err);
      return res.status(500).json({ message: "فشل إرسال الكود، تأكد إن البوت متصل." });
    }
  });

  // 7) تأكيد كود الاستعادة وتعيين باسورد جديد
  app.post("/api/auth/forgot/reset", (req: any, res: any) => {
    const phone = normalizePhone(req.body?.phone);
    const code = String(req.body?.code ?? "").trim();
    const newPassword = String(req.body?.newPassword ?? "");

    if (newPassword.length < 4) {
      return res.status(400).json({ message: "كلمة السر الجديدة لازم تكون 4 حروف على الأقل." });
    }

    const row = db
      .prepare(
        `SELECT * FROM otp_codes
         WHERE phone = ? AND purpose = 'reset' AND used = 0
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(phone) as any;

    if (!row || row.expires_at < Date.now()) {
      return res.status(400).json({ message: "الكود منتهي الصلاحية، اطلب كود جديد." });
    }
    if (row.attempts >= 5) {
      return res.status(429).json({ message: "عدد المحاولات خلص، اطلب كود جديد." });
    }
    if (row.code_hash !== hashOtp(code)) {
      db.prepare(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?`).run(row.id);
      return res.status(400).json({ message: "كود الاستعادة غير صحيح." });
    }

    const now = Date.now();
    db.prepare(`UPDATE otp_codes SET used = 1 WHERE id = ?`).run(row.id);
    db.prepare(`UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE phone = ?`).run(
      hashPassword(newPassword),
      now,
      phone
    );
    db.prepare(`DELETE FROM auth_sessions WHERE phone = ?`).run(phone);

    return res.json({ ok: true, message: "تم تغيير كلمة السر بنجاح، سجل دخول الآن." });
  });
}
