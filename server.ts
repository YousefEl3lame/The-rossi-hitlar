import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { createServer as createViteServer } from "vite";
import { syncCommandsToDatabase } from "./server/commands/catalog.ts";
import { executeBotCommand } from "./server/commands/engine.ts";
import { getEnvConfig } from "./server/config.ts";
import { checkpointDatabase, initDatabase, writeSystemLog } from "./server/db.ts";
import { createApiRouter } from "./server/routes/api.ts";
import { settleExpiredAuctions } from "./server/services/groupElite.ts";
import { expireStaleSubscriptions } from "./server/services/subscription.ts";
import { ensureTelegramBotHealthy, startTelegramBot, stopTelegramBot } from "./server/services/telegram.ts";
import {
  initWhatsappBridge,
  registerCommandExecutor,
  restoreSavedWhatsappSessions,
} from "./server/services/whatsapp.ts";

const OWNER_NUMBERS = new Set(["201140554100", "201123785198"]);
const DAILY_LIMIT_USER = 1;
const DAILY_LIMIT_OWNER = 500;
const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
const USAGE_FILE = path.join(DATA_DIR, "usage.json");

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizePhone(input: unknown): string {
  return String(input || "").split("@")[0].split(":")[0].replace(/\D/g, "");
}

function loadUsageStore(): { date: string; users: Record<string, number> } {
  const today = getTodayKey();
  if (!fs.existsSync(USAGE_FILE)) {
    return { date: today, users: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(USAGE_FILE, "utf8"));
    if (!parsed || parsed.date !== today || typeof parsed.users !== "object") {
      return { date: today, users: {} };
    }
    return { date: today, users: parsed.users };
  } catch {
    return { date: today, users: {} };
  }
}

function saveUsageStore(store: { date: string; users: Record<string, number> }): void {
  fs.mkdirSync(path.dirname(USAGE_FILE), { recursive: true });
  fs.writeFileSync(USAGE_FILE, JSON.stringify(store, null, 2));
}

function checkAndConsumeGroupRaidQuota(senderId: unknown): {
  allowed: boolean;
  current: number;
  limit: number;
  isOwner: boolean;
} {
  const key = normalizePhone(senderId) || String(senderId || "");
  const isOwner = OWNER_NUMBERS.has(key);
  const limit = isOwner ? DAILY_LIMIT_OWNER : DAILY_LIMIT_USER;
  const store = loadUsageStore();
  const current = Number(store.users[key] || 0);

  if (current >= limit) {
    return { allowed: false, current, limit, isOwner };
  }

  const next = current + 1;
  store.users[key] = next;
  saveUsageStore(store);
  return { allowed: true, current: next, limit, isOwner };
}

function extractInviteCode(text: string): string | null {
  const match = text.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
  return match ? match[1] : null;
}

async function bootstrap() {
  const cfg = getEnvConfig();
  initDatabase();
  syncCommandsToDatabase();
  initWhatsappBridge();
  void restoreSavedWhatsappSessions();
  registerCommandExecutor(async (ctx) => {
    const rawBody = String((ctx as { body?: string; text?: string; message?: string }).body ??
      (ctx as { text?: string }).text ??
      (ctx as { message?: string }).message ??
      "").trim();

    if (rawBody.startsWith(".تطير-جروبات")) {
      const sender =
        (ctx as { sender?: string; participant?: string; author?: string; from?: string }).sender ??
        (ctx as { participant?: string }).participant ??
        (ctx as { author?: string }).author ??
        (ctx as { from?: string }).from;

      const quota = checkAndConsumeGroupRaidQuota(sender);
      if (!quota.allowed) {
        return {
          reply: `تم استنفاد الحد اليومي (${quota.current}/${quota.limit}). سيتم التجديد غداً تلقائياً.`,
          allowed: false,
          commandName: "تطير-جروبات",
        };
      }

      const inviteCode = extractInviteCode(rawBody);
      if (!inviteCode) {
        return {
          reply: "صيغة الرابط غير صحيحة. أرسل رابط دعوة واتساب صالح.",
          allowed: false,
          commandName: "تطير-جروبات",
        };
      }

      return {
        reply: `جاري تجهيز تنفيذ أمر تطير الجروبات للكود ${inviteCode} (استخدامك اليوم: ${quota.current}/${quota.limit}).`,
        allowed: true,
        commandName: "تطير-جروبات",
        whatsappAction: {
          type: "random_group_raid",
          inviteCode,
          maxAddCount: 100,
          quota,
        },
      };
    }

    const res = await executeBotCommand(ctx);
    return {
      reply: res.reply,
      allowed: res.allowed,
      commandName: res.commandName,
      mentionedJids: res.mentionedJids,
      profilePhotoTargetJid: res.profilePhotoTargetJid,
      kickTargetJid: res.kickTargetJid,
      groupAdminAction: res.groupAdminAction,
      whatsappAction: res.whatsappAction,
    };
  });

  const app = express();
  app.set("trust proxy", 1);

  // Baseline security headers (CSP/frame compatible with AI Studio iframe)
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-XSS-Protection", "0");
    next();
  });

  app.use(express.json({ limit: "2mb" }));
  app.use("/api", createApiRouter());

  // Serve the pairing portal from web/index.html in both development and production.
  const pairingPage = cfg.isProduction
    ? path.resolve(process.cwd(), "dist/web/index.html")
    : path.resolve(process.cwd(), "web/index.html");

  app.get("/", (_req, res) => res.redirect("/pair"));
  app.get("/pair", (_req, res) => {
    if (!fs.existsSync(pairingPage)) {
      res.status(503).send("Pairing page is not available yet.");
      return;
    }
    res.sendFile(pairingPage);
  });

  if (cfg.isProduction && fs.existsSync(path.resolve(process.cwd(), "dist"))) {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "web", "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  // Periodic VIP expiry, auction settlement & bot connection watchdog (every 30s)
  const maintenanceTimer = setInterval(() => {
    try {
      expireStaleSubscriptions();
      settleExpiredAuctions();
    } catch {
      // ignore background timer failure
    }
    try {
      void restoreSavedWhatsappSessions();
      ensureTelegramBotHealthy();
    } catch {
      // ignore watchdog failure
    }
  }, 30_000);
  maintenanceTimer.unref();

  await startTelegramBot();

  const server = app.listen(cfg.port, "0.0.0.0", () => {
    writeSystemLog("info", "server", `Server listening on port ${cfg.port}`, {
      production: cfg.isProduction,
    });
    console.log(`ROSSI & HITLAR server running on http://0.0.0.0:${cfg.port}`);
  });

  process.on("unhandledRejection", (reason) => {
    writeSystemLog("error", "process", "Unhandled promise rejection", {
      error: reason instanceof Error ? reason.message : String(reason),
    });
  });

  process.on("uncaughtException", (err) => {
    writeSystemLog("error", "process", "Uncaught exception", {
      error: err.message,
    });
  });

  const shutdown = () => {
    stopTelegramBot();
    clearInterval(maintenanceTimer);
    checkpointDatabase();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

bootstrap().catch((err) => {
  console.error("Fatal server startup error:", err);
  process.exit(1);
});
