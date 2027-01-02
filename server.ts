import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createServer as createViteServer } from "vite";
import { syncCommandsToDatabase } from "./server/commands/catalog.ts";
import { executeBotCommand } from "./server/commands/engine.ts";
import { getEnvConfig } from "./server/config.ts";
import { checkpointDatabase, initDatabase, writeSystemLog } from "./server/db.ts";
import { createApiRouter } from "./server/routes/api.ts";
import { settleExpiredAuctions } from "./server/services/groupElite.ts";
import { expireStaleSubscriptions } from "./server/services/subscription.ts";
import {
  ensureTelegramBotHealthy,
  startTelegramBot,
  stopTelegramBot,
} from "./server/services/telegram.ts";
import {
  initWhatsappBridge,
  registerCommandExecutor,
  restoreSavedWhatsappSessions,
} from "./server/services/whatsapp.ts";

async function bootstrap() {
  const cfg = getEnvConfig();
  initDatabase();
  syncCommandsToDatabase();
  initWhatsappBridge();
  void restoreSavedWhatsappSessions().catch((err) => {
    writeSystemLog("error", "whatsapp-restore", "Initial WhatsApp session restore failed.", {
      error: err instanceof Error ? err.message : String(err),
    });
  });

  registerCommandExecutor(async (ctx) => {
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

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-XSS-Protection", "0");
    next();
  });

  app.use(express.json({ limit: "2mb" }));
  app.use("/api", createApiRouter());

  const distDir = path.resolve(process.cwd(), "dist");
  const pairingPage = cfg.isProduction
    ? path.join(distDir, "web", "installer.html")
    : path.resolve(process.cwd(), "web/installer.html");
  const appPage = cfg.isProduction
    ? path.join(distDir, "web", "index.html")
    : path.resolve(process.cwd(), "web/index.html");

  app.get("/", (_req, res) => res.redirect("/pair"));
  app.get("/pair", (_req, res) => {
    if (!fs.existsSync(pairingPage)) {
      res.status(503).send("Pairing page is not available yet.");
      return;
    }
    res.sendFile(pairingPage);
  });

  if (cfg.isProduction && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      if (!fs.existsSync(appPage)) {
        res.status(503).send("Application page is not available yet.");
        return;
      }
      res.sendFile(appPage);
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const maintenanceTimer = setInterval(() => {
    try {
      expireStaleSubscriptions();
      settleExpiredAuctions();
    } catch {
      // ignore background timer failure
    }
    try {
      void restoreSavedWhatsappSessions().catch((err) => {
        writeSystemLog("error", "whatsapp-restore", "WhatsApp session watchdog restore failed.", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      if (process.env.TELEGRAM_BOT_DISABLED !== 'true') ensureTelegramBotHealthy();
    } catch {
      // ignore watchdog failure
    }
  }, 30_000);
  maintenanceTimer.unref();

  // Start HTTP immediately; Telegram polling must not delay website readiness.
  if (process.env.TELEGRAM_BOT_DISABLED !== 'true') {
    void startTelegramBot();
  } else {
    console.log('Telegram polling is disabled on this service; standalone Telegram worker is expected.');
  }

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
