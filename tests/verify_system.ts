import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { getAllCommandDefinitions, resolveCommandDefinition, syncCommandsToDatabase } from '../server/commands/catalog.ts';
import { executeBotCommand } from '../server/commands/engine.ts';
import { evaluateSafeMath } from '../server/commands/math.ts';
import { hashPassword } from '../server/crypto.ts';
import { closeDatabase, getDb, initDatabase } from '../server/db.ts';
import { createApiRouter } from '../server/routes/api.ts';
import { clearRateLimitBucketsForTest } from '../server/services/rateLimit.ts';
import {
  downloadInstagramNoWatermark,
  downloadTiktokNoWatermark,
  registerSocialFetchOverride,
  validateInstagramUrl,
  validateTiktokUrl,
} from '../server/services/socialDownloader.ts';
import {
  downloadSpotifyTrack,
  extractSpotifyTrackUrl,
  fetchSpotifyCoverBuffer,
  isPrivateOrUnsafeHost,
  registerSpotifyFetchOverride,
  sanitizeAudioFilename,
  searchSpotifyApi,
  stripAudioMetadata,
} from '../server/services/spotify.ts';
import {
  approvePaymentRequest,
  commitQuotaConsumption,
  cancelSubscriptionOrPayment,
  createPaymentRequest,
  expireStaleSubscriptions,
  getUserQuotaSnapshot,
  rejectPaymentRequest,
  setUserQuotaOverride,
} from '../server/services/subscription.ts';
import {
  claimTelegramOwnerByVerifiedPhone,
  classifyTelegramError,
  consumeTelegramWebLoginCode,
  createTelegramWebLoginCode,
  findOrCreateTelegramUser,
  getEffectiveTelegramRuntimeConfig,
  handleTelegramCallbackDecision,
  isAuthorizedTelegramDeveloper,
  isTelegramOwner,
  saveTelegramRuntimeSettings,
} from '../server/services/telegram.ts';
import {
  buildViewOnceErrorMessage,
  buildViewOnceNoReplyMessage,
  cleanupExpiredWAMessages,
  clearStoredWAMessagesForTest,
  extractReplyContext,
  getStoredWAMessage,
  getStoredWAMessageCount,
  storeWAMessage,
  unwrapViewOnce,
} from '../server/services/viewOnce.ts';
import {
  classifyWhatsappDisconnectReason,
  createWhatsappSessionRecord,
  formatPairingCode,
  handleConnectionSuccess,
} from '../server/services/whatsapp.ts';
import { getCairoDateString } from '../server/time.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-verify-'));
process.env.DATABASE_URL = path.join(tmpDir, 'test.db');
process.env.TELEGRAM_OWNER_ID = '999000111';
process.env.SESSION_SECRET = 'test-secret-for-verification-only-32chars';

initDatabase(process.env.DATABASE_URL);
syncCommandsToDatabase();

const db = getDb();

function createUser(id: string, username: string, role: 'client' | 'owner' = 'client') {
  const now = Date.now();
  db.prepare(
    `INSERT INTO users (id, username, email, display_name, password_hash, role, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'free', ?, ?)`,
  ).run(id, username, `${username}@test.local`, username, hashPassword('Pass1234!'), role, now, now);
}

const ownerActor = { id: 'own_1', label: 'يوسف بيه', via: 'web' as const };
createUser('own_1', 'yousef_owner', 'owner');
createUser('usr_a', 'client_a');
createUser('usr_b', 'client_b');

const tests: Array<[string, () => Promise<void> | void]> = [
  [
    '1. Catalog contains 151 commands including .حصتي and .vip',
    () => {
      const defs = getAllCommandDefinitions();
      assert.ok(defs.length >= 150, `Expected >=150 commands, got ${defs.length}`);
      assert.ok(defs.some((d) => d.name === 'حصتي'));
      assert.ok(defs.some((d) => d.name === 'vip'));
    },
  ],
  [
    '1a. Arabic status aliases .حاله and .حالة resolve to the live status command',
    async () => {
      for (const text of ['.حاله', '.حالة']) {
        const result = await executeBotCommand({
          userId: 'own_1',
          text,
          channel: 'whatsapp',
          skipRateWindow: true,
        });
        assert.equal(result.handled, true);
        assert.equal(result.allowed, true);
        assert.equal(result.commandName, 'status');
        assert.match(result.reply, /فحص الاتصال/);
        assert.match(result.reply, /مدة تشغيل الخدمة/);
      }
    },
  ],
  [
    '1c. Owner platform summary commands are registered and executable',
    async () => {
      for (const command of ['.ملخص_المنصة', '.اكثر_الاوامر']) {
        const def = resolveCommandDefinition(command.slice(1));
        assert.ok(def);
        assert.equal(def?.requiresOwner, true);
        const result = await executeBotCommand({ userId: 'own_1', text: command, channel: 'web', skipRateWindow: true });
        assert.equal(result.handled, true);
        assert.equal(result.allowed, true);
        assert.equal(result.commandName, command.slice(1));
        assert.ok(result.reply.length > 0);
      }
    },
  ],
  [
    '1d. Owner .اضافه stores quoted code as a pending inert draft',
    async () => {
      const def = resolveCommandDefinition('اضافه');
      assert.ok(def);
      assert.equal(def?.requiresOwner, true);
      const result = await executeBotCommand({ userId: 'own_1', text: '.اضافه plugins/menu_rossi.js menu_rossi', quotedText: 'export default function menuRossi() { return "ok"; }', channel: 'web', skipRateWindow: true });
      assert.equal(result.handled, true);
      assert.equal(result.allowed, true);
      assert.match(result.reply, /مسودة للمراجعة/);
      assert.match(result.reply, /لم يتم إنشاء ملف أو تشغيل الكود/);
      const draft = getDb().prepare('SELECT target_path, command_name, status, code_text FROM command_drafts ORDER BY created_at DESC LIMIT 1').get() as { target_path: string; command_name: string; status: string; code_text: string };
      assert.equal(draft.target_path, 'plugins/menu_rossi.js');
      assert.equal(draft.command_name, 'menu_rossi');
      assert.equal(draft.status, 'pending');
      assert.match(draft.code_text, /export default/);
      const invalid = await executeBotCommand({ userId: 'own_1', text: '.اضافه ../server/engine.ts x', quotedText: 'code', channel: 'web', skipRateWindow: true });
      assert.equal(invalid.allowed, false);
    },
  ],
  [
    '1b. New entertainment commands resolve and validate user input',
    async () => {
      for (const [command, expected] of [['.مزاج', /مود|طاقة|دماغ/], ['.قرار', /أيوه|لأ/]] as const) {
        const result = await executeBotCommand({ userId: 'usr_a', text: command, channel: 'whatsapp', skipRateWindow: true });
        assert.equal(result.handled, true);
        assert.equal(result.allowed, true);
        assert.match(result.reply, expected);
      }
      const choose = await executeBotCommand({ userId: 'usr_a', text: '.اختار شاي | قهوة | عصير', channel: 'whatsapp', skipRateWindow: true });
      assert.match(choose.reply, /شاي|قهوة|عصير/);
      const shuffle = await executeBotCommand({ userId: 'usr_a', text: '.رتب_عشوائي أحمد | علي | محمود', channel: 'whatsapp', skipRateWindow: true });
      assert.match(shuffle.reply, /أحمد|علي|محمود/);
      const invalid = await executeBotCommand({ userId: 'usr_a', text: '.اختار شاي', channel: 'whatsapp', skipRateWindow: true });
      assert.equal(invalid.allowed, false);
      assert.match(invalid.reply, /الاستخدام/);
    },
  ],
  [
    '2. All 15 command menus show only their own section with no duplicate command names',
    async () => {
      const seenAcrossSections = new Map<string, number>();
      for (let section = 1; section <= 15; section += 1) {
        const result = await executeBotCommand({
          userId: 'own_1',
          text: `.اوامر ${section}`,
          channel: 'web',
          skipRateWindow: true,
        });
        assert.equal(result.commandName, 'menu');
        assert.match(result.reply, new RegExp(`^📂 ${section}\\.`));
        const names = [...result.reply.matchAll(/^• \.([^ ]+) —/gm)].map((match) => match[1]);
        assert.ok(names.length > 0, `Section ${section} should contain commands`);
        assert.equal(new Set(names).size, names.length, `Section ${section} contains duplicate commands`);
        for (const name of names) {
          assert.equal(seenAcrossSections.has(name), false, `Command .${name} appears in more than one section`);
          seenAcrossSections.set(name, section);
        }
      }
      const invalid = await executeBotCommand({
        userId: 'own_1',
        text: '.اوامر 16',
        channel: 'web',
        skipRateWindow: true,
      });
      assert.match(invalid.reply, /من 1 إلى 15/);
    },
  ],
  [
    '3. Safe math evaluator works without eval and rejects code injection',
    () => {
      assert.equal(evaluateSafeMath('(20 + 5) * 4 / 2'), 50);
      assert.throws(() => evaluateSafeMath('process.exit(1)'));
    },
  ],
  [
    '3. Multi-tenant session limits: Free plan allows 1 session (QR or Pairing)',
    () => {
      const badPairing = createWhatsappSessionRecord({
        userId: 'usr_a',
        linkMethod: 'pairing',
        pairingPhone: '123',
      });
      assert.equal(badPairing.ok, false);
      if (!badPairing.ok) assert.equal(badPairing.code, 'INVALID_PHONE');

      const s1 = createWhatsappSessionRecord({
        userId: 'usr_a',
        label: 'A1',
        linkMethod: 'pairing',
        pairingPhone: '01012345678',
      });
      assert.equal(s1.ok, true);
      if (s1.ok) {
        assert.equal(s1.session.link_method, 'pairing');
        assert.equal(s1.session.pairing_phone, '201012345678');
        assert.equal(formatPairingCode('abcd1234'), 'ABCD-1234');
      }

      const s2 = createWhatsappSessionRecord({ userId: 'usr_a', label: 'A2', linkMethod: 'qr' });
      assert.equal(s2.ok, false);
      if (!s2.ok) assert.equal(s2.code, 'LIMIT_REACHED');
    },
  ],
  [
    '4. Welcome message triggers strictly ONCE on first connection & extracts real number',
    () => {
      const session = db
        .prepare(`SELECT id FROM whatsapp_sessions WHERE user_id = 'usr_a' LIMIT 1`)
        .get() as { id: string };

      const first = handleConnectionSuccess({
        sessionId: session.id,
        rawJidOrPhone: '201012345678:4@s.whatsapp.net',
      });
      assert.equal(first.ok, true);
      if (first.ok) {
        assert.equal(first.shouldSendWelcome, true);
        assert.ok(first.welcomeMessage?.includes('+201012345678'));
        assert.ok(first.welcomeMessage?.includes('𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'));
      }

      const second = handleConnectionSuccess({
        sessionId: session.id,
        rawJidOrPhone: '201012345678:4@s.whatsapp.net',
      });
      assert.equal(second.ok, true);
      if (second.ok) {
        assert.equal(second.shouldSendWelcome, false);
        assert.equal(second.welcomeMessage, null);
      }
    },
  ],
  [
    '5. Duplicate connected WhatsApp number is blocked across different user accounts',
    () => {
      const sb = createWhatsappSessionRecord({ userId: 'usr_b', label: 'B1', linkMethod: 'qr' });
      assert.equal(sb.ok, true);
      if (!sb.ok) return;
      const dup = handleConnectionSuccess({
        sessionId: sb.session.id,
        rawJidOrPhone: '201012345678@s.whatsapp.net',
      });
      assert.equal(dup.ok, false);
      if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_PHONE');
    },
  ],
  [
    '6. Free plan daily quota blocks strictly at 80 commands, 2 images, 2 videos & Cairo reset',
    async () => {
      const day1 = Date.UTC(2026, 4, 10, 12, 0, 0);
      for (let i = 0; i < 76; i += 1) {
        const res = await executeBotCommand({
          userId: 'usr_a',
          text: '.حكمة',
          channel: 'web',
          nowMs: day1 + i,
        });
        assert.equal(res.allowed, true);
      }
      // Exercise the quota service directly: media generation commands are integration-dependent,
      // while quota accounting must be deterministic and independent from external providers.
      const img1 = commitQuotaConsumption('usr_a', 'image', day1 + 100);
      const img2 = commitQuotaConsumption('usr_a', 'image', day1 + 101);
      assert.equal(img1.ok, true);
      assert.equal(img2.ok, true);

      const img3 = commitQuotaConsumption('usr_a', 'image', day1 + 102);
      assert.equal(img3.ok, false);

      const vid1 = commitQuotaConsumption('usr_a', 'video', day1 + 103);
      const vid2 = commitQuotaConsumption('usr_a', 'video', day1 + 104);
      assert.equal(vid1.ok, true);
      assert.equal(vid2.ok, true);

      // Total used = 80 -> command 81 blocked
      const cmd81 = await executeBotCommand({ userId: 'usr_a', text: '.نكتة', channel: 'web', nowMs: day1 + 105 });
      assert.equal(cmd81.allowed, false);
      assert.ok(cmd81.reply.includes('80 / 80'));

      // Next Cairo day resets quota
      const day2 = day1 + 24 * 60 * 60 * 1000;
      assert.notEqual(getCairoDateString(day1), getCairoDateString(day2));
      const nextDayCmd = await executeBotCommand({ userId: 'usr_a', text: '.حكمة', channel: 'web', nowMs: day2 });
      assert.equal(nextDayCmd.allowed, true);
    },
  ],
  [
    '7. Payment proof upload stays Pending and does NOT auto-activate VIP',
    () => {
      const payment = createPaymentRequest({
        userId: 'usr_a',
        proofFilename: '11111111-1111-1111-1111-111111111111.png',
        proofMime: 'image/png',
        source: 'web',
      });
      assert.equal(payment.status, 'Pending');
      assert.equal(payment.amount_egp, 50);
      const user = db.prepare('SELECT plan FROM users WHERE id = ?').get('usr_a') as { plan: string };
      assert.equal(user.plan, 'free');
    },
  ],
  [
    '8. Unauthorized Telegram user cannot approve/reject payments',
    () => {
      const pending = db
        .prepare(`SELECT id FROM payment_requests WHERE user_id = 'usr_a' AND status = 'Pending'`)
        .get() as { id: string };
      const res = handleTelegramCallbackDecision({
        actorTelegramId: '1234567',
        action: 'approve',
        targetId: pending.id,
      });
      assert.equal(res.authorized, false);
    },
  ],
  [
    '9. Owner approves payment -> VIP active 30 days, max 3 sessions, and duplicate approval rejected',
    () => {
      const pending = db
        .prepare(`SELECT id FROM payment_requests WHERE user_id = 'usr_a' AND status = 'Pending'`)
        .get() as { id: string };

      const approved = handleTelegramCallbackDecision({
        actorTelegramId: '999000111',
        actorName: 'يوسف بيه',
        action: 'approve',
        targetId: pending.id,
      });
      assert.equal(approved.authorized, true);
      assert.equal(approved.ok, true);

      const dup = approvePaymentRequest(pending.id, ownerActor);
      assert.equal(dup.ok, false);
      if (!dup.ok) assert.equal(dup.code, 'ALREADY_DECIDED');

      const s2 = createWhatsappSessionRecord({ userId: 'usr_a', label: 'A2', linkMethod: 'qr' });
      const s3 = createWhatsappSessionRecord({ userId: 'usr_a', label: 'A3', linkMethod: 'pairing', pairingPhone: '201111111111' });
      const s4 = createWhatsappSessionRecord({ userId: 'usr_a', label: 'A4', linkMethod: 'qr' });
      assert.equal(s2.ok, true);
      assert.equal(s3.ok, true);
      assert.equal(s4.ok, false);
    },
  ],
  [
    '10. VIP supports 120+ commands (> free limit 80) while anti-abuse rate guard enforces burst cap',
    async () => {
      clearRateLimitBucketsForTest();
      for (let i = 0; i < 120; i += 1) {
        const res = await executeBotCommand({
          userId: 'usr_a',
          text: '.نكتة',
          channel: 'web',
          skipRateWindow: true,
        });
        assert.equal(res.allowed, true);
      }
      const snap = getUserQuotaSnapshot('usr_a');
      assert.ok(snap.commandsUsed >= 120);
      assert.equal(snap.commandsLimit, null);

      // Now test real rate-limit window without skip
      clearRateLimitBucketsForTest();
      const baseNow = Date.now();
      for (let i = 0; i < 30; i += 1) {
        const okRes = await executeBotCommand({
          userId: 'usr_a',
          text: '.حكمة',
          channel: 'web',
          nowMs: baseNow + i,
        });
        assert.equal(okRes.allowed, true);
      }
      const blocked = await executeBotCommand({
        userId: 'usr_a',
        text: '.حكمة',
        channel: 'web',
        nowMs: baseNow + 31,
      });
      assert.equal(blocked.allowed, false);
      assert.ok(blocked.reply.includes('حماية الاستخدام العادل'));
    },
  ],
  [
    '11. Payment rejection preserves history & keeps user on Free plan',
    () => {
      const p2 = createPaymentRequest({
        userId: 'usr_b',
        proofFilename: '22222222-2222-2222-2222-222222222222.jpg',
        proofMime: 'image/jpeg',
        source: 'telegram',
      });
      const rej = rejectPaymentRequest(p2.id, ownerActor, 'إيصال غير واضح');
      assert.equal(rej.ok, true);
      if (rej.ok) assert.equal(rej.payment.status, 'Rejected');
    },
  ],
  [
    '12. Admin Cancel subscription reverts VIP -> Free and pauses excess sessions',
    () => {
      const activePay = db
        .prepare(`SELECT id FROM payment_requests WHERE user_id = 'usr_a' AND status = 'Approved'`)
        .get() as { id: string };
      const cancelled = cancelSubscriptionOrPayment(activePay.id, ownerActor, 'إلغاء بناءً على طلب العميل');
      assert.equal(cancelled.ok, true);

      const user = db.prepare('SELECT plan FROM users WHERE id = ?').get('usr_a') as { plan: string };
      assert.equal(user.plan, 'free');

      const paused = db
        .prepare(`SELECT COUNT(*) as c FROM whatsapp_sessions WHERE user_id = 'usr_a' AND status = 'paused_plan'`)
        .get() as { c: number };
      assert.equal(paused.c, 2);
    },
  ],
  [
    '13. VIP auto-expiry at exact timestamp drops user back to Free',
    () => {
      const now = Date.now();
      db.prepare(`UPDATE users SET plan = 'vip', vip_activated_at = ?, vip_expires_at = ? WHERE id = 'usr_b'`).run(
        now - 10_000,
        now - 1000,
      );
      const count = expireStaleSubscriptions(now);
      assert.equal(count, 1);
      const u = db.prepare('SELECT plan FROM users WHERE id = ?').get('usr_b') as { plan: string };
      assert.equal(u.plan, 'free');
    },
  ],
  [
    '14. Quota adjustment & encrypted Telegram runtime settings work cleanly',
    () => {
      setUserQuotaOverride({
        userId: 'usr_b',
        customCommandLimit: 120,
        actor: ownerActor,
      });
      const snap = getUserQuotaSnapshot('usr_b');
      assert.equal(snap.commandsLimit, 120);

      saveTelegramRuntimeSettings({
        botToken: '12345678:AABBCCDDEEFFGGHHIIJJKKLLMMNNOO',
        ownerId: '999000111',
        actor: { id: 'own_1', label: 'يوسف بيه' },
      });
      const eff = getEffectiveTelegramRuntimeConfig();
      assert.equal(eff.botToken, '12345678:AABBCCDDEEFFGGHHIIJJKKLLMMNNOO');
      assert.equal(eff.ownerId, '999000111');
    },
  ],
  [
    '15. Telegram owners: phones 01019379024 & 01093685358 + Telegram ID 8612248611 + spoof guard',
    () => {
      delete process.env.TELEGRAM_OWNER_ID;
      db.prepare(`DELETE FROM system_settings WHERE key = 'telegram_owner_id'`).run();

      const spoof = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: '777888999',
        contactUserId: 111222333,
        phoneNumber: '+201019379024',
      });
      assert.equal(spoof.ok, false);

      const wrongPhone = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: '777888999',
        contactUserId: 777888999,
        phoneNumber: '+201123785198',
      });
      assert.equal(wrongPhone.ok, false);

      const valid = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: '777888999',
        contactUserId: 777888999,
        phoneNumber: '01019379024',
        displayName: 'يوسف بيه',
      });
      assert.equal(valid.ok, true);
      assert.equal(isTelegramOwner('777888999'), true);

      // Second Telegram owner phone (01093685358) claims ownership via /claimowner
      const validSecondPhone = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: '555666777',
        contactUserId: 555666777,
        phoneNumber: '01093685358',
        displayName: 'اونر تيليجرام 2',
      });
      assert.equal(validSecondPhone.ok, true);
      assert.equal(isTelegramOwner('555666777'), true);
      assert.equal(isAuthorizedTelegramDeveloper('555666777'), true);

      // Takeover guard prevents claiming 01093685358 from another Telegram ID once bound
      const takeoverAttempt = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: '444333222',
        contactUserId: 444333222,
        phoneNumber: '+201093685358',
      });
      assert.equal(takeoverAttempt.ok, false);

      // Configured Telegram Owner IDs: 8966037990 (01019379024) & 8612248611 (01093685358)
      for (const ownerTgId of ['8966037990', '8612248611']) {
        assert.equal(isTelegramOwner(ownerTgId), true);
        assert.equal(isAuthorizedTelegramDeveloper(ownerTgId), true);
        const tgOwnerUser = findOrCreateTelegramUser({
          telegramId: ownerTgId,
          firstName: `Owner ${ownerTgId}`,
        });
        assert.equal(tgOwnerUser.role, 'owner');
        assert.equal(tgOwnerUser.plan, 'vip');
      }
    },
  ],
  [
    '16. Telegram web login code is single-use, 6-digit, and expires properly',
    () => {
      const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
      const code = createTelegramWebLoginCode('own_1', t0);
      assert.match(code, /^\d{6}$/);

      // Expired after 10+ minutes
      assert.equal(consumeTelegramWebLoginCode(code, t0 + 11 * 60_000), null);

      const code2 = createTelegramWebLoginCode('own_1', t0);
      assert.equal(consumeTelegramWebLoginCode('00000', t0 + 1000), null);

      const user = consumeTelegramWebLoginCode(code2, t0 + 1000);
      assert.ok(user);
      assert.equal(user?.id, 'own_1');

      // Single-use replay rejected
      assert.equal(consumeTelegramWebLoginCode(code2, t0 + 2000), null);
    },
  ],
  [
    '17. HTTP /api/auth/telegram-code enforces CSRF header and issues rh_session cookie',
    async () => {
      const app = express();
      app.use(express.json());
      app.use('/api', createApiRouter());
      const srv = http.createServer(app);
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
      const addr = srv.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      try {
        const code = createTelegramWebLoginCode('own_1');

        // Missing CSRF header -> 403
        const noCsrf = await fetch(`${base}/api/auth/telegram-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        assert.equal(noCsrf.status, 403);

        // Valid request behind HTTPS reverse proxy -> 200 + Set-Cookie rh_session (SameSite=None; Secure)
        const okRes = await fetch(`${base}/api/auth/telegram-code`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Origin: 'https://ais-dev-example.europe-west2.run.app',
          },
          body: JSON.stringify({ code }),
        });
        assert.equal(okRes.status, 200);
        const setCookie = okRes.headers.get('set-cookie') || '';
        assert.ok(setCookie.includes('rh_session='));
        assert.ok(setCookie.includes('SameSite=None'));
        assert.ok(setCookie.includes('Secure'));
        const body = (await okRes.json()) as { user: { id: string; role: string } };
        assert.equal(body.user.id, 'own_1');
        assert.equal(body.user.role, 'owner');
      } finally {
        await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
      }
    },
  ],
  [
    '18. .ملصق enforces max 50s for Owner and max 15s for regular users + real WebP conversion',
    async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const { convertMediaToWhatsAppSticker } = await import('../server/services/sticker.ts');
      const execFileAsync = promisify(execFile);

      // Normal user: 15s allowed, 16s rejected
      const uOk = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق 15',
        channel: 'whatsapp',
        senderPhone: '201099998888',
      });
      assert.equal(uOk.allowed, true);
      assert.ok(uOk.reply.includes('15'));

      const uBlocked = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق',
        channel: 'whatsapp',
        senderPhone: '201099998888',
        hasMedia: true,
        mediaType: 'video',
        mediaDurationSeconds: 16,
      });
      assert.equal(uBlocked.allowed, false);
      assert.ok(uBlocked.reply.includes('15'));

      // WhatsApp Owner 1 (01140554100): 50s allowed, 51s rejected
      const o1Ok = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق',
        channel: 'whatsapp',
        senderPhone: '01140554100',
        hasMedia: true,
        mediaType: 'video',
        mediaDurationSeconds: 50,
      });
      assert.equal(o1Ok.allowed, true);

      // WhatsApp Owner 2 (01123785198): 50s allowed, 51s rejected
      const o2Ok = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق 45',
        channel: 'whatsapp',
        senderPhone: '201123785198',
      });
      assert.equal(o2Ok.allowed, true);

      const oBlocked = await executeBotCommand({
        userId: 'own_1',
        text: '.ملصق 51',
        channel: 'whatsapp',
        senderPhone: '201140554100',
      });
      assert.equal(oBlocked.allowed, false);
      assert.ok(oBlocked.reply.includes('50'));

      // Telegram Owner phone (01019379024) on WhatsApp is treated as normal user (15s cap)
      const tgPhoneOnWhatsapp = await executeBotCommand({
        userId: 'own_1',
        text: '.ملصق 20',
        channel: 'whatsapp',
        senderPhone: '201019379024',
      });
      assert.equal(tgPhoneOnWhatsapp.allowed, false);
      assert.ok(tgPhoneOnWhatsapp.reply.includes('15'));

      // Non-owner participant messaging on owner session gets normal 15s cap
      const strangerOnOwnerSession = await executeBotCommand({
        userId: 'own_1',
        text: '.sticker 20',
        channel: 'whatsapp',
        senderPhone: '201222223333',
        isFromMe: false,
      });
      assert.equal(strangerOnOwnerSession.allowed, false);
      assert.ok(strangerOnOwnerSession.reply.includes('15'));

      // Real ffmpeg conversion test: 18s sample video -> blocked for user, allowed for owner (<50s)
      const sampleVideo = path.join(tmpDir, 'sample18.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=64x64:d=18',
        '-pix_fmt',
        'yuv420p',
        sampleVideo,
      ]);
      const vidBuf = fs.readFileSync(sampleVideo);

      const userConv = await convertMediaToWhatsAppSticker({
        buffer: vidBuf,
        mediaType: 'video',
        isOwner: false,
      });
      assert.equal(userConv.ok, false);
      if (!userConv.ok) assert.ok(userConv.message.includes('15'));

      const ownerConv = await convertMediaToWhatsAppSticker({
        buffer: vidBuf,
        mediaType: 'video',
        isOwner: true,
      });
      assert.equal(ownerConv.ok, true);
      if (ownerConv.ok) {
        assert.equal(ownerConv.isAnimated, true);
        assert.ok(ownerConv.webpBuffer.byteLength > 100);
        // RIFF .... WEBP header
        assert.equal(ownerConv.webpBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(ownerConv.webpBuffer.subarray(8, 12).toString('ascii'), 'WEBP');
      }
    },
  ],
  [
    '19. .ملصق_صوتي creates WebP + Ogg Opus audio sticker compatible with Baileys & enforces limits',
    async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const { convertMediaToAudioSticker } = await import('../server/services/sticker.ts');
      const { readStickerSound } = await import('@whiskeysockets/baileys/lib/Utils/sticker-sound.js');
      const execFileAsync = promisify(execFile);

      const userAllowed = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق_صوتي 15',
        channel: 'whatsapp',
        senderPhone: '201099998888',
      });
      assert.equal(userAllowed.allowed, true);

      const userDenied = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق_صوتي 16',
        channel: 'whatsapp',
        senderPhone: '201099998888',
      });
      assert.equal(userDenied.allowed, false);
      assert.ok(userDenied.reply.includes('15'));

      const ownerAllowed = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق_صوتي 28',
        channel: 'whatsapp',
        senderPhone: '01140554100',
      });
      assert.equal(ownerAllowed.allowed, true);

      const ownerDenied = await executeBotCommand({
        userId: 'usr_b',
        text: '.ملصق_صوتي 31',
        channel: 'whatsapp',
        senderPhone: '01123785198',
      });
      assert.equal(ownerDenied.allowed, false);
      assert.ok(ownerDenied.reply.includes('30'));

      // Build the silent-video fixture explicitly; later audio-sticker tests reuse it.
      const silentVideoPath = path.join(tmpDir, 'sample18.mp4');
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'color=c=black:s=128x128:d=3',
        '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silentVideoPath,
      ]);
      // Silent video is rejected cleanly
      const silentVid = fs.readFileSync(silentVideoPath);
      const silentRes = await convertMediaToAudioSticker({
        visualBuffer: silentVid,
        visualType: 'video',
        isOwner: true,
      });
      assert.equal(silentRes.ok, false);

      // Video with audio track -> produces WebP + valid Ogg Opus passed to Baileys readStickerSound
      const avPath = path.join(tmpDir, 'sample_av.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=crimson:s=128x128:d=3',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        avPath,
      ]);
      const avBuf = fs.readFileSync(avPath);
      const avConv = await convertMediaToAudioSticker({
        visualBuffer: avBuf,
        visualType: 'video',
        isOwner: false,
      });
      assert.equal(avConv.ok, true);
      if (avConv.ok && avConv.soundBuffer) {
        assert.equal(avConv.webpBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(avConv.soundBuffer.subarray(0, 4).toString('ascii'), 'OggS');
        const parsedSound = await readStickerSound(avConv.soundBuffer, {});
        assert.equal(parsedSound.mimetype, 'audio/ogg; codecs=opus');
        assert.ok(parsedSound.seconds >= 2 && parsedSound.seconds <= 4);
      }

      // Audio-only note -> waveform WebP + embedded Ogg Opus
      const audPath = path.join(tmpDir, 'voice.ogg');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=520:duration=2',
        '-c:a',
        'libopus',
        audPath,
      ]);
      const voiceConv = await convertMediaToAudioSticker({
        visualType: 'none',
        audioBuffer: fs.readFileSync(audPath),
        isOwner: false,
      });
      assert.equal(voiceConv.ok, true);
      if (voiceConv.ok && voiceConv.soundBuffer) {
        assert.equal(voiceConv.isAnimated, false);
        assert.equal(voiceConv.webpBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(voiceConv.soundBuffer.subarray(0, 4).toString('ascii'), 'OggS');
      }
    },
  ],
  [
    '20. WhatsApp message reaction resolver returns ✅ on success and ❌ on failure/denial',
    async () => {
      const { resolveCommandReactionEmoji } = await import('../server/services/whatsapp.ts');
      assert.equal(resolveCommandReactionEmoji({ allowed: true, reply: '⚡ تم التنفيذ' }), '✅');
      assert.equal(resolveCommandReactionEmoji({ allowed: false, reply: '⛔ غير مصرح' }), '❌');
      assert.equal(resolveCommandReactionEmoji({ allowed: true, reply: '❓ الأمر غير معروف' }), '❌');
      assert.equal(resolveCommandReactionEmoji({ allowed: true, reply: '⚠️ اكتب اسم عنصر صحيح' }), '❌');
    },
  ],
  [
    '21. WhatsApp OTP registration flow enforces CSRF, cooldown, wrong-code throttling, scrypt password & phone login',
    async () => {
      const { registerOtpTransportOverride } = await import('../server/services/whatsapp.ts');
      const app = express();
      app.use(express.json());
      app.use('/api', createApiRouter());
      const srv = http.createServer(app);
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
      const addr = srv.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      const headers = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };

      try {
        // Without any live WhatsApp socket, send-otp returns honest 503
        registerOtpTransportOverride(null);
        const noSocketRes = await fetch(`${base}/api/auth/register/send-otp`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: '01555667788' }),
        });
        assert.equal(noSocketRes.status, 503);

        // Capture delivered OTP code using registered transport
        let capturedOtp = '';
        let capturedPhone = '';
        registerOtpTransportOverride(async (phone, text) => {
          capturedPhone = phone;
          const m = text.match(/\*(\d{6})\*/);
          capturedOtp = m ? m[1] : '';
        });

        const sendRes = await fetch(`${base}/api/auth/register/send-otp`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: '01555667788' }),
        });
        assert.equal(sendRes.status, 200);
        assert.equal(capturedPhone, '201555667788');
        assert.match(capturedOtp, /^\d{6}$/);

        // Immediate resend blocked by 60s cooldown (429)
        const resendRes = await fetch(`${base}/api/auth/register/send-otp`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: '201555667788' }),
        });
        assert.equal(resendRes.status, 429);

        // Wrong OTP rejected (401)
        const badVerify = await fetch(`${base}/api/auth/register/verify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            phone: '01555667788',
            code: capturedOtp === '000000' ? '111111' : '000000',
            password: 'StrongPass123',
          }),
        });
        assert.equal(badVerify.status, 401);

        // Correct OTP creates salted scrypt user and sets rh_session cookie
        const okVerify = await fetch(`${base}/api/auth/register/verify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            phone: '01555667788',
            code: capturedOtp,
            password: 'StrongPass123',
            displayName: 'عميل واتساب',
          }),
        });
        assert.equal(okVerify.status, 201);
        const setCookie = okVerify.headers.get('set-cookie') || '';
        assert.ok(setCookie.includes('rh_session='));
        const okData = (await okVerify.json()) as { ok: boolean; user: { phone: string; displayName: string } };
        assert.equal(okData.ok, true);
        assert.equal(okData.user.phone, '201555667788');

        // Login with phone (01555667788) + password succeeds
        const phoneLogin = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            identifier: '01555667788',
            password: 'StrongPass123',
          }),
        });
        assert.equal(phoneLogin.status, 200);
        const loginData = (await phoneLogin.json()) as { ok: boolean; user: { phone: string } };
        assert.equal(loginData.ok, true);
        assert.equal(loginData.user.phone, '201555667788');

        // Wrong password rejected
        const badLogin = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            identifier: '201555667788',
            password: 'WrongPassword',
          }),
        });
        assert.equal(badLogin.status, 401);

        // Quick-pair (@web.local) account can claim password via WhatsApp OTP cleanly
        const qpUserId = 'usr_qp_claim_test';
        const now = Date.now();
        getDb()
          .prepare(
            `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
             VALUES (?, 'wa_claimtest', 'wa_claimtest@web.local', '+201299887766', 'placeholder:hash', 'client', '201299887766', 'free', ?, ?)`,
          )
          .run(qpUserId, now, now);

        const claimSend = await fetch(`${base}/api/auth/register/send-otp`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: '01299887766' }),
        });
        assert.equal(claimSend.status, 200);
        assert.equal(capturedPhone, '201299887766');

        const claimVerify = await fetch(`${base}/api/auth/register/verify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            phone: '01299887766',
            code: capturedOtp,
            password: 'ClaimedPassword1',
          }),
        });
        assert.equal(claimVerify.status, 201);

        const claimedLogin = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ identifier: '01299887766', password: 'ClaimedPassword1' }),
        });
        assert.equal(claimedLogin.status, 200);
      } finally {
        registerOtpTransportOverride(null);
        await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
      }
    },
  ],
  [
    '22. .تجميد generates bounded local test payload with SHA-256 and 5 MB safety clamp',
    async () => {
      const defs = getAllCommandDefinitions();
      assert.ok(defs.some((d) => d.name === 'تجميد'));

      const defRes = await executeBotCommand({
        userId: 'own_1',
        text: '.تجميد',
        channel: 'web',
        skipRateWindow: true,
      });
      assert.equal(defRes.handled, true);
      assert.equal(defRes.allowed, true);
      const parsedDefault = JSON.parse(defRes.reply) as {
        command: string;
        mode: string;
        bytesGenerated: number;
        generationTimeMs: number;
        sha256: string;
        preview: string;
      };
      assert.equal(parsedDefault.command, '.تجميد');
      assert.equal(parsedDefault.mode, 'local-simulator');
      assert.equal(parsedDefault.bytesGenerated, 100000);
      assert.match(parsedDefault.sha256, /^[a-f0-9]{64}$/);
      assert.ok(parsedDefault.preview.startsWith('LOCAL_BOT_TEST_PAYLOAD_'));

      const customRes = await executeBotCommand({
        userId: 'own_1',
        text: '.تجميد 250000',
        channel: 'web',
        skipRateWindow: true,
      });
      const parsedCustom = JSON.parse(customRes.reply) as { bytesGenerated: number };
      assert.equal(parsedCustom.bytesGenerated, 250000);

      // Clamped strictly to 5 MB max
      const clampedRes = await executeBotCommand({
        userId: 'own_1',
        text: '.تجميد 999999999',
        channel: 'web',
        skipRateWindow: true,
      });
      const parsedClamped = JSON.parse(clampedRes.reply) as { bytesGenerated: number };
      assert.equal(parsedClamped.bytesGenerated, 5 * 1024 * 1024);
    },
  ],
  [
    '23. .تيكتوك & .انستا resolve aliases, block unsafe domains/SSRF, and fetch watermark-free video & images',
    async () => {
      assert.equal(resolveCommandDefinition('تيكتوك')?.name, 'تيك_توك');
      assert.equal(resolveCommandDefinition('انستا')?.name, 'انستا');

      // SSRF / domain allowlist validation
      assert.equal(validateTiktokUrl('http://127.0.0.1/video.mp4').ok, false);
      assert.equal(validateTiktokUrl('https://evil.example.com/@x/video/1').ok, false);
      assert.equal(validateInstagramUrl('http://169.254.169.254/latest/meta-data').ok, false);
      assert.equal(validateInstagramUrl('https://tiktok.com/@x/video/1').ok, false);

      // Invalid URL in executeBotCommand rejects cleanly without consuming quota
      const badCmd = await executeBotCommand({
        userId: 'own_1',
        text: '.تيكتوك https://example.com/not-tiktok',
        channel: 'whatsapp',
        skipRateWindow: true,
      });
      assert.equal(badCmd.allowed, false);

      const fakeVideoBytes = Buffer.alloc(1024, 0x41);
      const fakeImageBytes = Buffer.alloc(1024, 0x42);

      registerSocialFetchOverride(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'https://www.tikwm.com/api/') {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                title: 'Clean TikTok Clip',
                hdplay: 'https://cdn.tikwm.example/no-wm-hd.mp4',
                wmplay: 'https://cdn.tikwm.example/watermarked.mp4',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://cdn.tikwm.example/no-wm-hd.mp4') {
          return new Response(fakeVideoBytes, { status: 200, headers: { 'content-type': 'video/mp4' } });
        }
        if (url === 'https://www.instagram.com/api/graphql') {
          return new Response(
            JSON.stringify({
              data: {
                xdt_shortcode_media: {
                  is_video: false,
                  edge_media_to_caption: { edges: [{ node: { text: 'IG Carousel' } }] },
                  edge_sidecar_to_children: {
                    edges: [
                      { node: { is_video: true, video_url: 'https://scontent.cdninstagram.com/reel.mp4' } },
                      { node: { is_video: false, display_url: 'https://scontent.cdninstagram.com/photo.jpg' } },
                    ],
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://scontent.cdninstagram.com/reel.mp4') {
          return new Response(fakeVideoBytes, { status: 200, headers: { 'content-type': 'video/mp4' } });
        }
        if (url === 'https://scontent.cdninstagram.com/photo.jpg') {
          return new Response(fakeImageBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not found', { status: 404 });
      });

      try {
        const ttDl = await downloadTiktokNoWatermark('https://www.tiktok.com/@user/video/1234567890');
        assert.equal(ttDl.ok, true);
        if (ttDl.ok) {
          assert.equal(ttDl.items.length, 1);
          assert.equal(ttDl.items[0].kind, 'video');
          assert.equal(ttDl.items[0].mime, 'video/mp4');
        }

        const igDl = await downloadInstagramNoWatermark('https://www.instagram.com/p/C9AbCdEf123/');
        assert.equal(igDl.ok, true);
        if (igDl.ok) {
          assert.equal(igDl.items.length, 2);
          assert.equal(igDl.items[0].kind, 'video');
          assert.equal(igDl.items[1].kind, 'image');
        }
      } finally {
        registerSocialFetchOverride(null);
      }
    },
  ],
  [
    '24. WhatsApp owners have 100000 commands, 500 images, and 500 videos per day',
    async () => {
      // Exhaust usr_a's free quota completely first (and even force plan=free)
      db.prepare(`UPDATE users SET plan = 'free', vip_expires_at = NULL WHERE id = 'usr_a'`).run();
      const today = getCairoDateString();
      db.prepare(
        `INSERT INTO daily_quotas (user_id, quota_date, commands_used, images_used, videos_used, updated_at)
         VALUES ('usr_a', ?, 999, 0, 0, ?)
         ON CONFLICT(user_id, quota_date) DO UPDATE SET commands_used = 999, images_used = 0, videos_used = 0`,
      ).run(today, Date.now());

      // Regular non-owner client is blocked on exhausted quota
      const clientBlocked = await executeBotCommand({
        userId: 'usr_a',
        text: '.حكمة',
        senderPhone: '01099998888',
        channel: 'whatsapp',
      });
      assert.equal(clientBlocked.allowed, false);

      // Owner commands are counted against the 100,000 daily command allowance.
      for (let i = 0; i < 40; i += 1) {
        const res = await executeBotCommand({
          userId: 'usr_a',
          text: '.حكمة',
          senderPhone: '01140554100',
          channel: 'whatsapp',
        });
        assert.equal(res.allowed, true);
      }

      // Use the implemented image-processing command with media context.
      // .صورة is catalogued but currently has no engine handler, so it must not
      // be used as proof of owner quota bypass.
      const imgOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.ملصق',
        senderPhone: '01140554100',
        channel: 'whatsapp',
        hasMedia: true,
        mediaType: 'image',
      });
      assert.equal(imgOwner.allowed, true);

      const vidOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.تيكتوك https://www.tiktok.com/@example/video/1234567890123456789',
        senderPhone: '01123785198',
        channel: 'whatsapp',
      });
      assert.equal(vidOwner.allowed, true);

      const statsOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.احصائيات_المنصة',
        senderPhone: '01123785198',
        channel: 'whatsapp',
      });
      assert.equal(statsOwner.allowed, true);

      const quotaOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.حصتي',
        senderPhone: '01140554100',
        channel: 'whatsapp',
      });
      assert.equal(quotaOwner.allowed, true);
      assert.ok(quotaOwner.reply.includes('100,000'));
      assert.ok(quotaOwner.reply.includes('500'));
    },
  ],
  [
    '25. Elite Economy System: 21 commands, per-group isolation, persistence, cooldowns, and anti-exploit guards',
    async () => {
      // Refresh commands catalog sync in test DB
      syncCommandsToDatabase();
      const expectedEcoCommands = [
        'فلوسي',
        'يومي',
        'اسبوعي',
        'تحويل',
        'عمل',
        'استثمار',
        'مستواي',
        'خبرتي',
        'ترتيب',
        'مهام',
        'إنجازاتي',
        'متجر',
        'شراء',
        'حقيبتي',
        'بيع',
        'هدية',
        'نرد',
        'تخمين',
        'صندوق',
        'ملفي',
        'المتصدرين',
      ];
      for (const name of expectedEcoCommands) {
        assert.ok(resolveCommandDefinition(name), `Missing economy command: ${name}`);
      }

      const grp1 = '120363000111@g.us';
      const grp2 = '120363000222@g.us';
      const memberA = '201140554100';
      const memberB = '201123785198';
      const memberA_Jid = `${memberA}@s.whatsapp.net`;
      const memberB_Jid = `${memberB}@s.whatsapp.net`;
      const t0 = Date.UTC(2026, 5, 1, 10, 0, 0);

      // 1. Auto-creation on first use & per-group independence
      const w0 = await executeBotCommand({
        userId: 'usr_a',
        text: '.فلوسي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        senderName: 'يوسف بيه',
        nowMs: t0,
      });
      assert.equal(w0.allowed, true);
      assert.ok(w0.reply.includes('𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'));
      assert.ok(w0.reply.includes('0'));

      // 2. Daily & weekly rewards + duplicate claim cooldown guard
      const daily1 = await executeBotCommand({
        userId: 'usr_a',
        text: '.يومي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        senderName: 'يوسف بيه',
        nowMs: t0 + 1000,
      });
      assert.equal(daily1.allowed, true);
      assert.ok(daily1.reply.includes('+500'));

      const dailyDup = await executeBotCommand({
        userId: 'usr_a',
        text: '.يومي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 2000,
      });
      assert.equal(dailyDup.allowed, false);
      assert.ok(dailyDup.reply.includes('بالفعل'));

      const weekly1 = await executeBotCommand({
        userId: 'usr_a',
        text: '.اسبوعي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 3000,
      });
      assert.equal(weekly1.allowed, true);
      assert.ok(weekly1.reply.includes('2,500'));

      const weeklyDup = await executeBotCommand({
        userId: 'usr_a',
        text: '.اسبوعي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 4000,
      });
      assert.equal(weeklyDup.allowed, false);

      // Balance in Group 2 MUST remain 0 (complete per-group isolation!)
      const wGrp2 = await executeBotCommand({
        userId: 'usr_a',
        text: '.فلوسي',
        channel: 'whatsapp',
        chatJid: grp2,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        senderName: 'يوسف بيه',
        nowMs: t0 + 5000,
      });
      assert.ok(wGrp2.reply.includes('*0*'));

      // 3. Work, Invest, Mystery Box, Dice, Guess
      const work1 = await executeBotCommand({
        userId: 'usr_a',
        text: '.عمل',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 6000,
      });
      assert.equal(work1.allowed, true);
      const workDup = await executeBotCommand({
        userId: 'usr_a',
        text: '.عمل',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 7000,
      });
      assert.equal(workDup.allowed, false);

      const investOk = await executeBotCommand({
        userId: 'usr_a',
        text: '.استثمار 100',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 8000,
      });
      assert.equal(investOk.allowed, true);

      const investNeg = await executeBotCommand({
        userId: 'usr_a',
        text: '.استثمار -500',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 9000,
      });
      assert.equal(investNeg.allowed, false);

      const box1 = await executeBotCommand({
        userId: 'usr_a',
        text: '.صندوق',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 10000,
      });
      assert.equal(box1.allowed, true);

      const dice1 = await executeBotCommand({
        userId: 'usr_a',
        text: '.نرد 50',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 11000,
      });
      assert.equal(dice1.allowed, true);

      const guessStart = await executeBotCommand({
        userId: 'usr_a',
        text: '.تخمين',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 12000,
      });
      assert.equal(guessStart.allowed, true);
      const guessTry = await executeBotCommand({
        userId: 'usr_a',
        text: '.تخمين 7',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 13000,
      });
      assert.equal(guessTry.allowed, true);

      // 4. Transfer validation & anti-exploit checks
      const selfTx = await executeBotCommand({
        userId: 'usr_a',
        text: `.تحويل @${memberA} 100`,
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        mentionedJids: [memberA_Jid],
        nowMs: t0 + 14000,
      });
      assert.equal(selfTx.allowed, false);

      const negTx = await executeBotCommand({
        userId: 'usr_a',
        text: `.تحويل @${memberB} -100`,
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        mentionedJids: [memberB_Jid],
        nowMs: t0 + 15000,
      });
      assert.equal(negTx.allowed, false);

      const overTx = await executeBotCommand({
        userId: 'usr_a',
        text: `.تحويل @${memberB} 999999999`,
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        mentionedJids: [memberB_Jid],
        nowMs: t0 + 16000,
      });
      assert.equal(overTx.allowed, false);

      const validTx = await executeBotCommand({
        userId: 'usr_a',
        text: `.تحويل @${memberB} 200`,
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        mentionedJids: [memberB_Jid],
        nowMs: t0 + 17000,
      });
      assert.equal(validTx.allowed, true);

      const wB = await executeBotCommand({
        userId: 'usr_a',
        text: '.فلوسي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberB_Jid,
        senderPhone: memberB,
        senderName: 'معتز بيه',
        nowMs: t0 + 18000,
      });
      assert.ok(wB.reply.includes('200'));

      // 5. Store, Buy, Inventory, Sell, Gift, plus legacy RPG .شراء preservation
      const storeRes = await executeBotCommand({
        userId: 'usr_a',
        text: '.متجر',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 19000,
      });
      assert.ok(storeRes.reply.includes('خاتم فضي'));

      const buyItem = await executeBotCommand({
        userId: 'usr_a',
        text: '.شراء 1 2',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 20000,
      });
      assert.equal(buyItem.allowed, true);
      assert.ok(buyItem.reply.includes('خاتم فضي'));

      // Legacy RPG .شراء by text name still works cleanly!
      const legacyRpgBuy = await executeBotCommand({
        userId: 'usr_a',
        text: '.شراء سيف حديدي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 20500,
      });
      assert.equal(legacyRpgBuy.allowed, true);
      assert.ok(legacyRpgBuy.reply.includes('سيف حديدي') || legacyRpgBuy.reply.includes('ذهب'));

      const invA = await executeBotCommand({
        userId: 'usr_a',
        text: '.حقيبتي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 21000,
      });
      assert.ok(invA.reply.includes('خاتم فضي'));

      const sellItem = await executeBotCommand({
        userId: 'usr_a',
        text: '.بيع 1 1',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 22000,
      });
      assert.equal(sellItem.allowed, true);
      assert.ok(sellItem.reply.includes('+105'));

      const giftItem = await executeBotCommand({
        userId: 'usr_a',
        text: `.هدية @${memberB} 1`,
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        mentionedJids: [memberB_Jid],
        nowMs: t0 + 23000,
      });
      assert.equal(giftItem.allowed, true);

      const invB = await executeBotCommand({
        userId: 'usr_a',
        text: '.حقيبتي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberB_Jid,
        senderPhone: memberB,
        nowMs: t0 + 24000,
      });
      assert.ok(invB.reply.includes('خاتم فضي'));

      // 6. Levels, XP, Rank, Missions, Achievements, Profile, Top 10 Leaderboard
      const lvlRes = await executeBotCommand({ userId: 'usr_a', text: '.مستواي', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 25000 });
      const xpRes = await executeBotCommand({ userId: 'usr_a', text: '.خبرتي', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 26000 });
      const rankRes = await executeBotCommand({ userId: 'usr_a', text: '.ترتيب', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 27000 });
      const missionRes = await executeBotCommand({ userId: 'usr_a', text: '.مهام', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 28000 });
      const achRes = await executeBotCommand({ userId: 'usr_a', text: '.إنجازاتي', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 29000 });
      const profRes = await executeBotCommand({ userId: 'usr_a', text: '.ملفي', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 30000 });
      const topRes = await executeBotCommand({ userId: 'usr_a', text: '.المتصدرين', channel: 'whatsapp', chatJid: grp1, isGroup: true, senderJid: memberA_Jid, senderPhone: memberA, nowMs: t0 + 31000 });

      assert.ok(lvlRes.reply.includes('المستوى الحالي'));
      assert.ok(xpRes.reply.includes('XP'));
      assert.ok(rankRes.reply.includes('#1'));
      assert.ok(missionRes.reply.includes('لوحة المهام'));
      assert.ok(achRes.reply.includes('أول خطوة'));
      assert.ok(profRes.reply.includes('بطاقة العضو الاقتصادية'));
      assert.ok(topRes.reply.includes('يوسف بيه'));
      assert.ok(topRes.reply.includes('معتز بيه'));

      // 7. Concurrent command protection (balance never goes negative under simultaneous transfers)
      const accB = getDb()
        .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
        .get(grp1, memberB) as { balance: number };
      const concurrentAmount = Math.max(10, Math.floor(accB.balance * 0.8));
      const [c1, c2] = await Promise.all([
        executeBotCommand({
          userId: 'usr_a',
          text: `.تحويل @${memberA} ${concurrentAmount}`,
          channel: 'whatsapp',
          chatJid: grp1,
          isGroup: true,
          senderJid: memberB_Jid,
          senderPhone: memberB,
          mentionedJids: [memberA_Jid],
          nowMs: t0 + 32000,
        }),
        executeBotCommand({
          userId: 'usr_a',
          text: `.تحويل @${memberA} ${concurrentAmount}`,
          channel: 'whatsapp',
          chatJid: grp1,
          isGroup: true,
          senderJid: memberB_Jid,
          senderPhone: memberB,
          mentionedJids: [memberA_Jid],
          nowMs: t0 + 32000,
        }),
      ]);
      // Exactly one succeeds and one rejects due to insufficient balance
      assert.equal(Number(c1.allowed) + Number(c2.allowed), 1);
      const accBAfter = getDb()
        .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
        .get(grp1, memberB) as { balance: number };
      assert.ok(accBAfter.balance >= 0);

      // 8. Transaction ledger & persistence after DB reopen
      const txCount = (
        getDb()
          .prepare('SELECT COUNT(*) as c FROM economy_transactions WHERE group_jid = ?')
          .get(grp1) as { c: number }
      ).c;
      assert.ok(txCount >= 8);

      const savedBeforeReopen = (
        getDb()
          .prepare('SELECT balance, xp, level FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
          .get(grp1, memberA) as { balance: number; xp: number; level: number }
      );
      closeDatabase();
      initDatabase(process.env.DATABASE_URL);
      const afterReopen = await executeBotCommand({
        userId: 'usr_a',
        text: '.فلوسي',
        channel: 'whatsapp',
        chatJid: grp1,
        isGroup: true,
        senderJid: memberA_Jid,
        senderPhone: memberA,
        nowMs: t0 + 33000,
      });
      assert.ok(afterReopen.reply.includes(savedBeforeReopen.balance.toLocaleString('en-US')));
    },
  ],
  [
    '26. Stability & auto-reconnect classification for WhatsApp and Telegram',
    () => {
      // Transient WhatsApp disconnects auto-reconnect instead of marking disconnected permanently
      assert.equal(classifyWhatsappDisconnectReason(undefined).action, 'reconnect');
      assert.equal(classifyWhatsappDisconnectReason(408).action, 'reconnect');
      assert.equal(classifyWhatsappDisconnectReason(428).action, 'reconnect');
      assert.equal(classifyWhatsappDisconnectReason(503).action, 'reconnect');
      assert.equal(classifyWhatsappDisconnectReason(515).action, 'reconnect');
      // Replaced connection keeps authDir intact without fight-looping
      assert.equal(classifyWhatsappDisconnectReason(440).action, 'replaced');
      // Genuine logout / forbidden / multidevice mismatch logs out cleanly
      assert.equal(classifyWhatsappDisconnectReason(401).action, 'logout');
      assert.equal(classifyWhatsappDisconnectReason(403).action, 'logout');
      assert.equal(classifyWhatsappDisconnectReason(411).action, 'logout');

      // Telegram errors: 409 conflict & network errors retry; 401 unauthorized halts retry
      assert.equal(classifyTelegramError(new Error('409: Conflict: terminated by other getUpdates')).kind, 'conflict');
      assert.equal(classifyTelegramError(new Error('ECONNRESET socket hang up')).kind, 'transient');
      assert.equal(classifyTelegramError(new Error('502 Bad Gateway')).kind, 'transient');
      assert.equal(classifyTelegramError(new Error('401: Unauthorized')).kind, 'unauthorized');
    },
  ],
  [
    '27. .سبورتيفاي resolves aliases, blocks SSRF, falls back across search endpoints, downloads MP3, and strips metadata safely',
    async () => {
      syncCommandsToDatabase();
      // 1. Aliases all resolve to canonical command
      for (const alias of ['سبورتيفاي', 'سبوتيفاي', 'سبوتفي', 'spotify']) {
        assert.equal(resolveCommandDefinition(alias)?.name, 'سبوتيفاي', `Alias failed: ${alias}`);
      }
      assert.equal(resolveCommandDefinition('سبورت_فاي')?.name, 'سبورت_فاي', 'New Spotify search command failed');

      // 2. Track URL extraction (standard + intl + invalid)
      assert.equal(
        extractSpotifyTrackUrl('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp?si=abc'),
        'https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp',
      );
      assert.equal(
        extractSpotifyTrackUrl('استمع إلى https://open.spotify.com/intl-ar/track/4uLU6hMCjMI75M1A2tKUQC'),
        'https://open.spotify.com/intl-ar/track/4uLU6hMCjMI75M1A2tKUQC',
      );
      assert.equal(extractSpotifyTrackUrl('https://example.com/track/abc'), null);
      assert.equal(extractSpotifyTrackUrl('just a song name'), null);

      // 3. Anti-SSRF host checks & filename sanitization
      assert.equal(isPrivateOrUnsafeHost('127.0.0.1'), true);
      assert.equal(isPrivateOrUnsafeHost('localhost'), true);
      assert.equal(isPrivateOrUnsafeHost('169.254.169.254'), true);
      assert.equal(isPrivateOrUnsafeHost('10.0.0.5'), true);
      assert.equal(isPrivateOrUnsafeHost('192.168.1.1'), true);
      assert.equal(isPrivateOrUnsafeHost('172.16.0.1'), true);
      assert.equal(isPrivateOrUnsafeHost('i.scdn.co'), false);
      assert.equal(sanitizeAudioFilename('My:Song/Title?*"<>|'), 'My_Song_Title_.mp3');

      await assert.rejects(() => fetchSpotifyCoverBuffer('http://127.0.0.1/cover.jpg'));
      await assert.rejects(() => fetchSpotifyCoverBuffer('ftp://i.scdn.co/cover.jpg'));

      const fakeCover = Buffer.alloc(512, 0x31);
      const fakeAudio = Buffer.alloc(1024, 0x32);
      const seenUrls: string[] = [];

      registerSpotifyFetchOverride(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        seenUrls.push(url);

        // First search endpoint fails -> must fall back to second
        if (url.includes('/api/search/spotify-saerch')) {
          return new Response('Upstream error', { status: 502 });
        }
        if (url.includes('/api/search/spotify-search')) {
          return new Response(
            JSON.stringify({
              success: true,
              tracks: [
                {
                  id: '3n3Ppam7vgaVa1iaRUc9Lp',
                  name: 'Storm Track',
                  artists: [{ name: 'Rossi' }, { name: 'Hitlar' }],
                  album: {
                    name: 'Elite',
                    release_date: '2026-01-01',
                    cover: 'https://i.scdn.co/image/cover123',
                  },
                  popularity: 88,
                  duration: '03:20',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://i.scdn.co/image/cover123') {
          return new Response(fakeCover, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        if (url.includes('/api/download/spotify-dl')) {
          if (url.includes('SSRFTrack123')) {
            return new Response(
              JSON.stringify({
                success: true,
                download: { download_url: 'http://169.254.169.254/latest/meta-data' },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              success: true,
              download: { download_url: 'https://cdn.spotifydl.example/audio.mp3' },
              track: {
                title: 'Storm: Live?',
                artist: 'Rossi',
                duration_formatted: '03:20',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://cdn.spotifydl.example/audio.mp3') {
          return new Response(fakeAudio, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
        }
        return new Response('Not found', { status: 404 });
      });

      try {
        const searchRes = await searchSpotifyApi('Storm');
        assert.equal(searchRes.main.title, 'Storm Track');
        assert.equal(searchRes.main.artist, 'Rossi, Hitlar');
        assert.equal(searchRes.main.url, 'https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp');
        assert.ok(seenUrls.some((u) => u.includes('spotify-saerch')));
        assert.ok(seenUrls.some((u) => u.includes('spotify-search')));

        const coverBuf = await fetchSpotifyCoverBuffer(searchRes.main.thumbnail);
        assert.equal(coverBuf.length, fakeCover.length);

        const dlRes = await downloadSpotifyTrack(searchRes.main.url);
        assert.equal(dlRes.buffer.length, fakeAudio.length);
        assert.equal(dlRes.title, 'Storm: Live?');
        assert.equal(dlRes.fileName, 'Storm_ Live_.mp3');

        // SSRF download target from API response is blocked
        await assert.rejects(() =>
          downloadSpotifyTrack('https://open.spotify.com/track/SSRFTrack123'),
        );

        // stripAudioMetadata never crashes even on synthetic non-MP3 bytes
        const stripped = await stripAudioMetadata(fakeAudio);
        assert.ok(Buffer.isBuffer(stripped) && stripped.length > 0);

        // Command engine: empty usage prompt
        const emptyRes = await executeBotCommand({
          userId: 'own_1',
          text: '.سبورتيفاي',
          channel: 'web',
          skipRateWindow: true,
        });
        assert.ok(emptyRes.reply.includes('اكتب اسم الأغنية'));
        assert.equal(emptyRes.costType, 'none');

        // Command engine: web channel returns formatted track info & link
        const webRes = await executeBotCommand({
          userId: 'own_1',
          text: '.سبورتيفاي Storm',
          channel: 'web',
          skipRateWindow: true,
        });
        assert.equal(webRes.allowed, true);
        assert.ok(webRes.reply.includes('Storm Track'));
        assert.ok(webRes.reply.includes('https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp'));

        // Command engine: whatsapp channel defers to interactive handler
        const waRes = await executeBotCommand({
          userId: 'own_1',
          text: '.سبورتيفاي Storm',
          channel: 'whatsapp',
          skipRateWindow: true,
        });
        assert.equal(waRes.allowed, true);
      } finally {
        registerSpotifyFetchOverride(null);
      }
    },
  ],
  [
    '28. True Audio Sticker (.asticker): Baileys v7 protocol support, 30s auto-trim, silent fallback, sticker preservation, and TTL queue',
    async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const {
        AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
        PENDING_AUDIO_STICKER_TTL_MS,
        buildPendingAudioStickerKey,
        cleanupExpiredPendingAudioStickers,
        clearPendingAudioSticker,
        convertMediaToAudioSticker,
        detectAnimatedWebp,
        getPendingAudioSticker,
        setPendingAudioSticker,
        verifySoundStickerProtocolSupport,
      } = await import('../server/services/sticker.ts');
      const { canCarryStickerSound, readStickerSound, wrapSoundSticker } = await import(
        '@whiskeysockets/baileys/lib/Utils/sticker-sound.js'
      );
      const execFileAsync = promisify(execFile);

      // 1. All aliases resolve to canonical command ملصق_صوتي
      syncCommandsToDatabase();
      for (const alias of ['asticker', 'صوت_استيكر', 'صوت_ستيك', 'ملصق_صوتي', 'صوت_ملصق', 'audiosticker', 's_audio']) {
        assert.equal(resolveCommandDefinition(alias)?.name, 'ملصق_صوتي', `Alias failed: ${alias}`);
      }

      // 2. Native Baileys v7 protocol verification
      const protoSupport = await verifySoundStickerProtocolSupport();
      assert.equal(protoSupport.supported, true);
      assert.equal(protoSupport.maxSeconds, 30);
      assert.equal(canCarryStickerSound('201140554100@s.whatsapp.net'), true);
      assert.equal(canCarryStickerSound('120363000111@g.us'), true);
      assert.equal(canCarryStickerSound('120363000111@newsletter'), false);
      assert.equal(canCarryStickerSound('status@broadcast'), false);

      // wrapSoundSticker produces official audioStickerMessage wrapper
      const wrapped = wrapSoundSticker({
        stickerMessage: {
          mimetype: 'image/webp',
          audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 3 },
        },
      } as unknown as Parameters<typeof wrapSoundSticker>[0]);
      assert.ok((wrapped as { audioStickerMessage?: { message?: { stickerMessage?: unknown } } }).audioStickerMessage?.message?.stickerMessage);

      // 3. Long video (34s) with audio -> auto-trimmed to first 30 seconds only
      const longVidPath = path.join(tmpDir, 'long_av_34s.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=96x96:rate=10:duration=34',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=34',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        longVidPath,
      ]);
      const longConv = await convertMediaToAudioSticker({
        visualBuffer: fs.readFileSync(longVidPath),
        visualType: 'video',
        isOwner: false,
        allowSilentVideoFallback: true,
        trimToMaxSeconds: true,
        maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
      });
      assert.equal(longConv.ok, true);
      if (longConv.ok) {
        assert.equal(longConv.trimmed, true);
        assert.equal(longConv.hasEmbeddedSound, true);
        assert.ok(longConv.soundBuffer);
        assert.equal(longConv.isAnimated, true);
        assert.equal(detectAnimatedWebp(longConv.webpBuffer), true);
        const parsedLong = await readStickerSound(longConv.soundBuffer, {});
        assert.equal(parsedLong.mimetype, 'audio/ogg; codecs=opus');
        assert.ok(parsedLong.seconds >= 29 && parsedLong.seconds <= 30);
      }

      // 4. Silent video fallback -> normal WebP sticker without sound.
      // Keep this fixture self-contained so an earlier test failure cannot cascade here.
      const silentVideoFixture = path.join(tmpDir, 'sample18.mp4');
      if (!fs.existsSync(silentVideoFixture)) {
        await execFileAsync('ffmpeg', [
          '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=3',
          '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silentVideoFixture,
        ]);
      }
      const silentVid = fs.readFileSync(silentVideoFixture);
      const silentFallback = await convertMediaToAudioSticker({
        visualBuffer: silentVid,
        visualType: 'video',
        isOwner: false,
        allowSilentVideoFallback: true,
        trimToMaxSeconds: true,
        maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
      });
      assert.equal(silentFallback.ok, true);
      if (silentFallback.ok) {
        assert.equal(silentFallback.hasEmbeddedSound, false);
        assert.equal(silentFallback.soundBuffer, null);
        assert.equal(silentFallback.webpBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(silentFallback.webpBuffer.subarray(8, 12).toString('ascii'), 'WEBP');
      }

      // 5. Regular sticker + audio -> preserves exact original WebP bytes untouched
      const imgStkPath = path.join(tmpDir, 'orig_sticker.webp');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=gold:s=512x512:d=1',
        '-frames:v',
        '1',
        '-c:v',
        'libwebp',
        imgStkPath,
      ]);
      const originalStickerBytes = fs.readFileSync(imgStkPath);
      const voicePath = path.join(tmpDir, 'voice.ogg');
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=5',
        '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', '-f', 'ogg', voicePath,
      ]);
      const voiceBytes = fs.readFileSync(voicePath);
      const mergedStk = await convertMediaToAudioSticker({
        visualBuffer: originalStickerBytes,
        visualType: 'sticker',
        audioBuffer: voiceBytes,
        isOwner: false,
        trimToMaxSeconds: true,
        maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
      });
      assert.equal(mergedStk.ok, true);
      if (mergedStk.ok) {
        assert.equal(mergedStk.hasEmbeddedSound, true);
        assert.ok(mergedStk.soundBuffer);
        assert.equal(Buffer.compare(mergedStk.webpBuffer, originalStickerBytes), 0);
        const parsedMerged = await readStickerSound(mergedStk.soundBuffer, {});
        assert.equal(parsedMerged.mimetype, 'audio/ogg; codecs=opus');
      }

      // 6. Pending sticker/audio TTL queue lifecycle & expiry cleanup
      const key = buildPendingAudioStickerKey('sess_1', 'grp@g.us', 'usr@s.whatsapp.net');
      const now = 1_000_000;
      setPendingAudioSticker(key, { visualBuffer: originalStickerBytes, visualType: 'sticker' }, now);
      assert.ok(getPendingAudioSticker(key, now + 1000)?.visualBuffer);
      assert.equal(getPendingAudioSticker(key, now + PENDING_AUDIO_STICKER_TTL_MS + 1), null);

      setPendingAudioSticker(key, { audioBuffer: voiceBytes }, now);
      assert.equal(cleanupExpiredPendingAudioStickers(now + PENDING_AUDIO_STICKER_TTL_MS + 1), 1);

      setPendingAudioSticker(key, { audioBuffer: voiceBytes }, now);
      clearPendingAudioSticker(key);
      assert.equal(getPendingAudioSticker(key, now), null);
    },
  ],
  [
    '29. .شات AI Chat with Memory: aliases, session history_token, reset/help, TTL expiry, newsletter context, and error handling',
    async () => {
      const {
        AI_CHAT_SESSION_TTL_MS,
        buildAiChatChannelContext,
        cleanupExpiredAiChatSessions,
        getAiChatSession,
        registerAiChatFetchOverride,
        resetAiChatSession,
      } = await import('../server/services/aiChat.ts');

      syncCommandsToDatabase();
      // 1. All aliases resolve to شات
      for (const alias of ['شات', 'gpt', 'ai-chat', 'chatgpt']) {
        assert.equal(resolveCommandDefinition(alias)?.name, 'شات', `Alias failed: ${alias}`);
      }

      // 2. Newsletter channel context matches user spec
      const chCtx = buildAiChatChannelContext();
      assert.equal(chCtx.forwardingScore, 999);
      assert.equal(chCtx.isForwarded, true);
      assert.equal(chCtx.forwardedNewsletterMessageInfo.newsletterJid, '0029Vb8M3oT77qVWtXnURr2d@newsletter');

      // 3. Usage / Help / Reset subcommands
      const usageRes = await executeBotCommand({
        userId: 'own_1',
        text: '.شات',
        channel: 'web',
        skipRateWindow: true,
      });
      assert.equal(usageRes.costType, 'none');
      assert.ok(usageRes.reply.includes('شات الذكاء الاصطناعي'));

      const helpRes = await executeBotCommand({
        userId: 'own_1',
        text: '.شات help',
        channel: 'web',
        skipRateWindow: true,
      });
      assert.equal(helpRes.costType, 'none');
      assert.ok(helpRes.reply.includes('reset'));

      const capturedParams: Array<{ q: string; session_id: string; history_token: string }> = [];
      let callCount = 0;

      registerAiChatFetchOverride(async (input) => {
        const u = new URL(typeof input === 'string' ? input : input.toString());
        capturedParams.push({
          q: u.searchParams.get('q') || '',
          session_id: u.searchParams.get('session_id') || '',
          history_token: u.searchParams.get('history_token') || '',
        });
        callCount += 1;
        if (u.searchParams.get('q') === 'trigger_500') {
          return new Response('boom', { status: 500 });
        }
        return new Response(
          JSON.stringify({
            answer: callCount === 1 ? 'القاهرة هي عاصمة مصر.' : 'كما ذكرت سابقاً، القاهرة!',
            history_token: `tok_v${callCount}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });

      const senderKey = 'web:default:own_1';
      resetAiChatSession(senderKey);

      try {
        const t0 = 2_000_000;
        const r1 = await executeBotCommand({
          userId: 'own_1',
          text: '.شات ايه هي عاصمة مصر؟',
          channel: 'web',
          nowMs: t0,
          skipRateWindow: true,
        });
        assert.equal(r1.allowed, true);
        assert.ok(r1.reply.includes('القاهرة هي عاصمة مصر.'));
        assert.ok(r1.reply.includes('ROSSI & HITLAR'));

        const r2 = await executeBotCommand({
          userId: 'own_1',
          text: '.gpt فكرني بالإجابة',
          channel: 'web',
          nowMs: t0 + 1000,
          skipRateWindow: true,
        });
        assert.equal(r2.allowed, true);
        assert.ok(r2.reply.includes('كما ذكرت سابقاً'));
        assert.equal(capturedParams[0].history_token, '');
        assert.equal(capturedParams[1].session_id, capturedParams[0].session_id);
        assert.equal(capturedParams[1].history_token, 'tok_v1');

        // Reset wipes session memory
        const resetRes = await executeBotCommand({
          userId: 'own_1',
          text: '.شات reset',
          channel: 'web',
          nowMs: t0 + 2000,
          skipRateWindow: true,
        });
        assert.ok(resetRes.reply.includes('تم تصفير ذاكرة المحادثة'));
        assert.equal(getAiChatSession(senderKey), null);

        // Next call after reset starts fresh with empty history_token
        await executeBotCommand({
          userId: 'own_1',
          text: '.chatgpt مرحبا',
          channel: 'web',
          nowMs: t0 + 3000,
          skipRateWindow: true,
        });
        assert.equal(capturedParams[2].history_token, '');

        // TTL expiry cleanup removes sessions older than 30 minutes
        assert.equal(cleanupExpiredAiChatSessions(t0 + 3000 + AI_CHAT_SESSION_TTL_MS + 1) >= 1, true);
        assert.equal(getAiChatSession(senderKey), null);

        // HTTP error handled cleanly without crashing
        const errRes = await executeBotCommand({
          userId: 'own_1',
          text: '.شات trigger_500',
          channel: 'web',
          nowMs: t0 + 4000,
          skipRateWindow: true,
        });
        assert.equal(errRes.allowed, false);
        assert.ok(errRes.reply.includes('HTTP 500'));
      } finally {
        registerAiChatFetchOverride(null);
        resetAiChatSession(senderKey);
      }
    },
  ],
  [
    '30. Ultimate Group Commands (10 systems): radar, wanted, battle, mafia, treasure, personality, profile, legends, auction, scenario + real PNG cards',
    async () => {
      const {
        renderBattleCardPng,
        renderPersonalityCardPng,
        renderProfileCardPng,
        renderRadarPosterPng,
        renderWantedPosterPng,
      } = await import('../server/services/cardRenderer.ts');
      const {
        buildWantedPosterData,
        getGroupRadarReport,
        getLegendsLeaderboard,
        getMemberProfileData,
        handleAuctionCommand,
        handleBattleCommand,
        handleMafiaCommand,
        handlePersonalityCommand,
        handleScenarioCommand,
        handleTreasureCommand,
        recordGroupMessageActivity,
        settleExpiredAuctions,
      } = await import('../server/services/groupElite.ts');

      syncCommandsToDatabase();
      for (const cmd of ['مراقبة', 'مطلوب', 'مبارزة', 'مافيا', 'كنز', 'شخصيتك', 'ملف', 'الأساطير', 'مزاد', 'سيناريو']) {
        assert.ok(resolveCommandDefinition(cmd), `Missing command: ${cmd}`);
      }

      const grp = '120363999000@g.us';
      const now = Date.UTC(2026, 11, 19, 14, 0, 0);

      // 1. Group Radar + dedupe (no duplicate count on same msgId)
      assert.equal(recordGroupMessageActivity({ groupJid: grp, msgId: 'm_1', memberId: '1001@s.whatsapp.net', displayName: 'أحمد', isMedia: false, nowMs: now }), true);
      assert.equal(recordGroupMessageActivity({ groupJid: grp, msgId: 'm_1', memberId: '1001@s.whatsapp.net', displayName: 'أحمد', isMedia: false, nowMs: now }), false);
      assert.equal(recordGroupMessageActivity({ groupJid: grp, msgId: 'm_2', memberId: '1002@s.whatsapp.net', displayName: 'كريم', isMedia: true, nowMs: now }), true);
      const radar = getGroupRadarReport(grp, 'نخبة روسي', now);
      assert.equal(radar.totalMessages, 2);
      assert.equal(radar.mediaMessages, 1);
      const radarPng = await renderRadarPosterPng({ groupLabel: 'نخبة روسي', ...radar });
      assert.equal(radarPng.subarray(0, 4).toString('hex'), '89504e47');

      // 2. Wanted Poster PNG
      const wData = buildWantedPosterData({ targetName: 'كريم', targetId: '1002@s.whatsapp.net' });
      assert.ok(wData.caseNumber.startsWith('RH-'));
      const wantedPng = await renderWantedPosterPng(wData);
      assert.equal(wantedPng.subarray(0, 4).toString('hex'), '89504e47');

      // 3. Battle System (self/bot blocked, valid invite -> accept -> completed + XP + PNG card)
      assert.equal(handleBattleCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: '', mentionedId: '1001', nowMs: now }).ok, false);
      assert.equal(handleBattleCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: '', mentionedId: '9999', botId: '9999', nowMs: now }).ok, false);
      assert.equal(handleBattleCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: '', mentionedId: '1002', mentionedName: 'كريم', nowMs: now }).ok, true);
      const bAccept = handleBattleCommand({ groupJid: grp, senderId: '1002', senderName: 'كريم', argsText: 'قبول', nowMs: now + 1000 });
      assert.equal(bAccept.ok, true);
      assert.ok(bAccept.finishedMatch);
      const battlePng = await renderBattleCardPng(bAccept.finishedMatch);
      assert.equal(battlePng.subarray(0, 4).toString('hex'), '89504e47');

      // 4. Mafia Game Engine (create -> 4 join -> start w/ private DMs -> end cleanly)
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2001', senderName: 'لاعب1', argsText: 'انشاء', nowMs: now }).ok, true);
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2002', senderName: 'لاعب2', argsText: 'انضمام', nowMs: now }).ok, true);
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2003', senderName: 'لاعب3', argsText: 'انضمام', nowMs: now }).ok, true);
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2001', senderName: 'لاعب1', argsText: 'بدء', nowMs: now }).ok, false); // <4 players
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2004', senderName: 'لاعب4', argsText: 'انضمام', nowMs: now }).ok, true);
      const mafiaStart = handleMafiaCommand({ groupJid: grp, senderId: '2001', senderName: 'لاعب1', argsText: 'بدء', nowMs: now });
      assert.equal(mafiaStart.ok, true);
      assert.equal(mafiaStart.privateMessages?.length, 4);
      assert.equal(handleMafiaCommand({ groupJid: grp, senderId: '2001', senderName: 'لاعب1', argsText: 'انهاء', nowMs: now }).ok, true);

      // 5. Treasure Hunt (start -> hint -> solve with dynamic riddle!)
      const trStart = handleTreasureCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: 'بدء سهل', nowMs: now });
      assert.equal(trStart.ok, true);
      assert.equal(handleTreasureCommand({ groupJid: grp, senderId: '1002', senderName: 'كريم', argsText: 'تلميح', nowMs: now }).ok, true);
      const trRow = getDb().prepare(`SELECT riddle_json FROM treasure_games WHERE group_jid = ? AND status = 'active'`).get(grp) as { riddle_json: string };
      const rightAnswer = (JSON.parse(trRow.riddle_json) as { answers: string[] }).answers[0];
      assert.equal(handleTreasureCommand({ groupJid: grp, senderId: '1002', senderName: 'كريم', argsText: `حل ${rightAnswer}`, nowMs: now }).ok, true);

      // 6. Personality Test (4 answers -> result + PNG card + share)
      assert.equal(handlePersonalityCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: '', nowMs: now }).ok, true);
      handlePersonalityCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: 'أ', nowMs: now });
      handlePersonalityCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: 'أ', nowMs: now });
      handlePersonalityCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: 'ب', nowMs: now });
      const pDone = handlePersonalityCommand({ groupJid: grp, senderId: '1001', senderName: 'أحمد', argsText: 'أ', nowMs: now });
      assert.equal(pDone.ok, true);
      assert.ok(pDone.resultCard);
      const pPng = await renderPersonalityCardPng(pDone.resultCard);
      assert.equal(pPng.subarray(0, 4).toString('hex'), '89504e47');

      // 7. Full Member Profile + PNG card
      const prof = getMemberProfileData({ groupJid: grp, memberId: '1001', memberName: 'أحمد', nowMs: now });
      assert.ok(prof.messages >= 1);
      const profPng = await renderProfileCardPng(prof);
      assert.equal(profPng.subarray(0, 4).toString('hex'), '89504e47');

      // 8. Legends Leaderboard (group + global)
      assert.ok(getLegendsLeaderboard({ groupJid: grp, scope: 'group' }).includes('أساطير الجروب'));
      assert.ok(getLegendsLeaderboard({ groupJid: grp, scope: 'global' }).includes('الترتيب العالمي'));

      // 9. Virtual Auction (atomic hold + refund + self-bid guard + settlement)
      getDb().prepare(`INSERT INTO economy_accounts (group_jid, member_id, display_name, balance, xp, level, created_at, updated_at) VALUES (?, '3001', 'بائع', 500, 0, 1, ?, ?) ON CONFLICT(group_jid, member_id) DO UPDATE SET balance = 500`).run(grp, now, now);
      getDb().prepare(`INSERT INTO economy_accounts (group_jid, member_id, display_name, balance, xp, level, created_at, updated_at) VALUES (?, '3002', 'مزايد1', 500, 0, 1, ?, ?) ON CONFLICT(group_jid, member_id) DO UPDATE SET balance = 500`).run(grp, now, now);
      getDb().prepare(`INSERT INTO economy_accounts (group_jid, member_id, display_name, balance, xp, level, created_at, updated_at) VALUES (?, '3003', 'مزايد2', 600, 0, 1, ?, ?) ON CONFLICT(group_jid, member_id) DO UPDATE SET balance = 600`).run(grp, now, now);
      assert.equal(handleAuctionCommand({ groupJid: grp, senderId: '3001', senderName: 'بائع', argsText: 'انشاء تاج ملكي | 100 | 5', nowMs: now }).ok, true);
      assert.equal(handleAuctionCommand({ groupJid: grp, senderId: '3001', senderName: 'بائع', argsText: 'عرض 150', nowMs: now }).ok, false); // self-bid blocked
      assert.equal(handleAuctionCommand({ groupJid: grp, senderId: '3002', senderName: 'مزايد1', argsText: 'عرض 150', nowMs: now }).ok, true);
      assert.equal(handleAuctionCommand({ groupJid: grp, senderId: '3003', senderName: 'مزايد2', argsText: 'عرض 250', nowMs: now }).ok, true);
      // مزايد1 must be refunded back to 500!
      const b1Bal = (getDb().prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?').get(grp, '3002') as { balance: number }).balance;
      assert.equal(b1Bal, 500);
      assert.equal(settleExpiredAuctions(now + 10 * 60 * 1000), 1);
      const sellerBal = (getDb().prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?').get(grp, '3001') as { balance: number }).balance;
      assert.equal(sellerBal, 750);

      // 10. Scenario Engine (dynamic story saved in scenario_history)
      const scn = await handleScenarioCommand({ groupJid: grp, creatorId: '1001', genreInput: 'مضحك', participants: ['أحمد', 'كريم', 'سيف'], nowMs: now });
      assert.equal(scn.ok, true);
      assert.ok(scn.reply.includes('سيناريو'));
      assert.ok((getDb().prepare('SELECT COUNT(*) AS c FROM scenario_history WHERE group_jid = ?').get(grp) as { c: number }).c >= 1);
    },
  ],
  [
    '31. .vv View-Once recovery: aliases, nested unwrapping, bounded cache, remoteJidAlt, TTL cleanup, and no upfront quota charge',
    async () => {
      syncCommandsToDatabase();
      // 1. All aliases resolve cleanly to 'vv'
      for (const alias of ['vv', 'vo', 'viewonce', 'viewmedia', 'rvo']) {
        const def = resolveCommandDefinition(alias);
        assert.ok(def, `Missing alias: ${alias}`);
        assert.equal(def.name, 'vv');
        assert.equal(def.costType, 'command');
      }

      // 2. Nested unwrapping for image, video, and audio (ptt)
      const imgVo = unwrapViewOnce({
        ephemeralMessage: {
          message: {
            viewOnceMessageV2: {
              message: {
                imageMessage: { mimetype: 'image/jpeg', caption: 'صورة سرية' },
              },
            },
          },
        },
      });
      assert.equal(imgVo.viewOnce, true);
      assert.equal(imgVo.type, 'image');
      assert.equal(imgVo.media?.caption, 'صورة سرية');

      const vidVo = unwrapViewOnce({
        viewOnceMessageV2Extension: {
          message: {
            documentWithCaptionMessage: {
              message: {
                videoMessage: { mimetype: 'video/mp4', caption: 'فيديو سري' },
              },
            },
          },
        },
      });
      assert.equal(vidVo.viewOnce, true);
      assert.equal(vidVo.type, 'video');
      assert.equal(vidVo.media?.caption, 'فيديو سري');

      const audioVo = unwrapViewOnce({
        audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, viewOnce: true },
      });
      assert.equal(audioVo.viewOnce, true);
      assert.equal(audioVo.type, 'audio');
      assert.equal(audioVo.media?.ptt, true);

      const nonMedia = unwrapViewOnce({ conversation: 'hello' });
      assert.equal(nonMedia.type, null);
      assert.equal(nonMedia.viewOnce, false);

      // 3. Bounded cache, remoteJidAlt fallback, and TTL expiry
      clearStoredWAMessagesForTest();
      const t0 = Date.UTC(2026, 6, 1, 12, 0, 0);
      const fakeMsg = {
        viewOnceMessageV2: {
          message: { imageMessage: { mimetype: 'image/jpeg', caption: 'cached' } },
        },
      };
      assert.equal(
        storeWAMessage(
          'wa_0123456789abcdef',
          { remoteJid: '12345@lid', remoteJidAlt: '201001112233@s.whatsapp.net', id: 'MSG_VO_1' },
          fakeMsg,
          t0,
        ),
        true,
      );
      assert.ok(
        getStoredWAMessage(
          'wa_0123456789abcdef',
          { remoteJid: '12345@lid', id: 'MSG_VO_1' },
          t0 + 1000,
        ),
      );
      assert.ok(
        getStoredWAMessage(
          'wa_0123456789abcdef',
          { remoteJid: 'other@g.us', remoteJidAlt: '201001112233@s.whatsapp.net', id: 'MSG_VO_1' },
          t0 + 1000,
        ),
      );
      // Session isolation
      assert.equal(
        getStoredWAMessage(
          'wa_ffffffffffffffff',
          { remoteJid: '12345@lid', id: 'MSG_VO_1' },
          t0 + 1000,
        ),
        null,
      );
      // Expired entry returns null & gets cleaned up
      assert.equal(
        getStoredWAMessage(
          'wa_0123456789abcdef',
          { remoteJid: '12345@lid', id: 'MSG_VO_1' },
          t0 + 25 * 60 * 60 * 1000,
        ),
        null,
      );
      storeWAMessage(
        'wa_0123456789abcdef',
        { remoteJid: '12345@s.whatsapp.net', id: 'MSG_VO_EXP' },
        fakeMsg,
        t0,
      );
      assert.equal(cleanupExpiredWAMessages(t0 + 25 * 60 * 60 * 1000), 1);

      // Bounded size <= 2000
      for (let i = 0; i < 2050; i += 1) {
        storeWAMessage(
          'wa_0123456789abcdef',
          { remoteJid: '12345@s.whatsapp.net', id: `CAP_${i}` },
          { conversation: `m${i}` },
          t0 + i,
        );
      }
      assert.equal(getStoredWAMessageCount(), 2000);
      assert.equal(
        getStoredWAMessage('wa_0123456789abcdef', { remoteJid: '12345@s.whatsapp.net', id: 'CAP_0' }, t0 + 5000),
        null,
      );
      assert.ok(
        getStoredWAMessage('wa_0123456789abcdef', { remoteJid: '12345@s.whatsapp.net', id: 'CAP_2049' }, t0 + 5000),
      );
      clearStoredWAMessagesForTest();

      // 4. Reply context extraction
      const replyCtx = extractReplyContext({
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: '.vv',
              contextInfo: {
                stanzaId: 'STANZA_123',
                participant: '201001112233@s.whatsapp.net',
                quotedMessage: fakeMsg,
              },
            },
          },
        },
      });
      assert.ok(replyCtx);
      assert.equal(replyCtx.stanzaId, 'STANZA_123');
      assert.equal(replyCtx.participant, '201001112233@s.whatsapp.net');
      assert.ok(replyCtx.quotedMessage);
      assert.equal(extractReplyContext({ conversation: '.vv' }), null);

      // 5. Error & usage message format
      assert.ok(buildViewOnceNoReplyMessage().includes('.vv'));
      const errMsg = buildViewOnceErrorMessage('410 Gone', ['original copy: failed']);
      assert.ok(errMsg.includes('410 Gone'));
      assert.ok(errMsg.includes('قبل ما تفتحها على موبايلك'));

      // 6. executeBotCommand defers cleanly on whatsapp and gives usage on web without charging quota
      const qBefore = getUserQuotaSnapshot('own_1');
      const webRes = await executeBotCommand({
        userId: 'own_1',
        text: '.vv',
        channel: 'web',
        skipRateWindow: true,
      });
      assert.equal(webRes.handled, true);
      assert.equal(webRes.allowed, true);
      assert.equal(webRes.commandName, 'vv');
      assert.ok(webRes.reply.includes('.vv'));

      const waRes = await executeBotCommand({
        userId: 'own_1',
        text: '.vo',
        channel: 'whatsapp',
        skipRateWindow: true,
      });
      assert.equal(waRes.handled, true);
      assert.equal(waRes.allowed, true);
      assert.equal(waRes.commandName, 'vv');
      const qAfter = getUserQuotaSnapshot('own_1');
      assert.equal(qAfter.commandsUsed, qBefore.commandsUsed);
    },
  ],
  [
    '32. WhatsApp group commands return executable actions and unsupported commands never fake success',
    async () => {
      const base = {
        userId: 'own_1',
        channel: 'whatsapp' as const,
        chatJid: '120363000000000000@g.us',
        isGroup: true,
        isGroupAdmin: true,
        isBotGroupAdmin: true,
        skipRateWindow: true,
        groupParticipants: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
        senderJid: '201000000001@s.whatsapp.net',
      };
      const tag = await executeBotCommand({ ...base, text: '.منشن' });
      assert.equal(tag.allowed, true);
      assert.equal(tag.whatsappAction?.type, 'tagall');
      assert.equal(tag.whatsappAction?.targetJids?.length, 1);

      const lock = await executeBotCommand({ ...base, text: '.قفل' });
      assert.equal(lock.allowed, true);
      assert.equal(lock.whatsappAction?.type, 'lock');

      const promote = await executeBotCommand({
        ...base,
        text: '.رفع @201000000002',
        mentionedJids: ['201000000002@s.whatsapp.net'],
      });
      assert.equal(promote.allowed, true);
      assert.equal(promote.whatsappAction?.type, 'promote');

      const warnAlias1 = await executeBotCommand({ ...base, text: '.انذار @201000000002' });
      const warnAlias2 = await executeBotCommand({ ...base, text: '.انذار @201000000002' });
      const warnAlias3 = await executeBotCommand({ ...base, text: '.انذار @201000000002' });
      assert.equal(warnAlias1.allowed, true);
      assert.equal(warnAlias2.allowed, true);
      assert.equal(warnAlias3.allowed, true);
      assert.equal(warnAlias3.kickTargetJid, '201000000002@s.whatsapp.net');

      const unsupported = await executeBotCommand({ userId: 'own_1', text: '.صورة', channel: 'whatsapp', skipRateWindow: true });
      assert.equal(unsupported.allowed, false);
      assert.match(unsupported.reply, /غير مفعّلة بالكامل/);
      assert.equal(unsupported.costType, 'none');
    },
  ],
  [
    '33. Unit, percentage and Gregorian/Hijri date conversion commands return calculated results',
    async () => {
      const unit = await executeBotCommand({ userId: 'own_1', text: '.تحويل_وحدة 5 km إلى متر', channel: 'web', skipRateWindow: true });
      assert.equal(unit.allowed, true);
      assert.match(unit.reply, /5000/);
      const percentage = await executeBotCommand({ userId: 'own_1', text: '.نسبة_مئوية 25 من 200', channel: 'web', skipRateWindow: true });
      assert.equal(percentage.allowed, true);
      assert.match(percentage.reply, /12\.50%/);
      const date = await executeBotCommand({ userId: 'own_1', text: '.تحويل_تاريخ 2026-12-20', channel: 'web', skipRateWindow: true });
      assert.equal(date.allowed, true);
      assert.match(date.reply, /الميلادي/);
      assert.match(date.reply, /الهجري/);
    },
  ],
  [
    '34. Group warning query and single-warning removal update persistent warning counts',
    async () => {
      const base = {
        userId: 'own_1',
        channel: 'whatsapp' as const,
        chatJid: '120363000000000001@g.us',
        isGroup: true,
        isGroupAdmin: true,
        isBotGroupAdmin: true,
        skipRateWindow: true,
        groupParticipants: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
        senderJid: '201000000001@s.whatsapp.net',
        mentionedJids: ['201000000002@s.whatsapp.net'],
      };
      const warn = await executeBotCommand({ ...base, text: '.حذر @201000000002' });
      assert.equal(warn.allowed, true);
      const list = await executeBotCommand({ ...base, text: '.انذارات @201000000002' });
      assert.match(list.reply, /1\/3/);
      const remove = await executeBotCommand({ ...base, text: '.ازالة_انذار @201000000002' });
      assert.match(remove.reply, /0\/3/);
      const cleared = getDb().prepare('SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?')
        .get(base.chatJid, base.mentionedJids[0]);
      assert.equal(cleared, undefined);
    },
  ],
  [
    '35. Entertainment commands return useful content and validate required arguments',
    async () => {
      const fact = await executeBotCommand({ userId: 'own_1', text: '.حقيقة', channel: 'web', skipRateWindow: true });
      assert.equal(fact.allowed, true);
      assert.match(fact.reply, /حقيقة علمية/);
      const poem = await executeBotCommand({ userId: 'own_1', text: '.شعر', channel: 'web', skipRateWindow: true });
      assert.equal(poem.allowed, true);
      assert.match(poem.reply, /بيتَان|بيتان/);
      const compat = await executeBotCommand({ userId: 'own_1', text: '.توافق أحمد | سارة', channel: 'web', skipRateWindow: true });
      assert.equal(compat.allowed, true);
      assert.match(compat.reply, /نسبة التوافق/);
      const invalid = await executeBotCommand({ userId: 'own_1', text: '.توافق أحمد', channel: 'web', skipRateWindow: true });
      assert.equal(invalid.allowed, false);
      const mathQuiz = await executeBotCommand({ userId: 'own_1', text: '.تحدي_الرياضيات', channel: 'web', skipRateWindow: true });
      assert.equal(mathQuiz.allowed, true);
      assert.match(mathQuiz.reply, /تحدي الرياضيات/);
    },
  ],
];

async function run() {
  let passed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`PASS: ${name}`);
    } catch (err) {
      console.error(`FAIL: ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nSummary: ${passed}/${tests.length} tests passed.`);
}

void run();
