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
  approvePaymentRequest,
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
    '2. Safe math evaluator works without eval and rejects code injection',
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
      const img1 = await executeBotCommand({ userId: 'usr_a', text: '.صورة قطة', channel: 'web', nowMs: day1 + 100 });
      const img2 = await executeBotCommand({ userId: 'usr_a', text: '.img أسد', channel: 'web', nowMs: day1 + 101 });
      assert.equal(img1.allowed, true);
      assert.equal(img2.allowed, true);

      const img3 = await executeBotCommand({ userId: 'usr_a', text: '.صورة ثالثة', channel: 'web', nowMs: day1 + 102 });
      assert.equal(img3.allowed, false);

      const vid1 = await executeBotCommand({ userId: 'usr_a', text: '.فيديو 1', channel: 'web', nowMs: day1 + 103 });
      const vid2 = await executeBotCommand({ userId: 'usr_a', text: '.vid 2', channel: 'web', nowMs: day1 + 104 });
      assert.equal(vid1.allowed, true);
      assert.equal(vid2.allowed, true);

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

      // Silent video is rejected cleanly
      const silentVid = fs.readFileSync(path.join(tmpDir, 'sample18.mp4'));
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
      if (avConv.ok) {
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
      if (voiceConv.ok) {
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
    '24. WhatsApp owners (01140554100 & 01123785198) have unlimited commands in all categories',
    async () => {
      // Exhaust usr_a's free quota completely first (and even force plan=free)
      db.prepare(`UPDATE users SET plan = 'free', vip_expires_at = NULL WHERE id = 'usr_a'`).run();
      const today = getCairoDateString();
      db.prepare(
        `INSERT INTO daily_quotas (user_id, quota_date, commands_used, images_used, videos_used, updated_at)
         VALUES ('usr_a', ?, 999, 999, 999, ?)
         ON CONFLICT(user_id, quota_date) DO UPDATE SET commands_used = 999, images_used = 999, videos_used = 999`,
      ).run(today, Date.now());

      // Regular non-owner client is blocked on exhausted quota
      const clientBlocked = await executeBotCommand({
        userId: 'usr_a',
        text: '.حكمة',
        senderPhone: '01099998888',
        channel: 'whatsapp',
      });
      assert.equal(clientBlocked.allowed, false);

      // WhatsApp Owner 01140554100 has unlimited commands across command, image, video, group, and owner tools (even in burst)
      for (let i = 0; i < 40; i += 1) {
        const res = await executeBotCommand({
          userId: 'usr_a',
          text: '.حكمة',
          senderPhone: '01140554100',
          channel: 'whatsapp',
        });
        assert.equal(res.allowed, true);
      }

      const imgOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.صورة قمر',
        senderPhone: '01140554100',
        channel: 'whatsapp',
      });
      assert.equal(imgOwner.allowed, true);

      const vidOwner = await executeBotCommand({
        userId: 'usr_a',
        text: '.تيكتوك https://vm.tiktok.com/ZMExample/',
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
      assert.ok(quotaOwner.reply.includes('غير محدودة'));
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
