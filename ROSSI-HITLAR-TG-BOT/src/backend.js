const config = require('./config');

function endpoint(path) {
  if (!config.backendUrl || !config.installerSecret) {
    throw new Error('خدمة الحسابات المشتركة غير مضبوطة في إعدادات البوت.');
  }
  return config.backendUrl + '/api/telegram/installer/' + path;
}

async function postJson(path, body) {
  const response = await fetch(endpoint(path), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Installer-Secret': config.installerSecret
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'تعذر الاتصال بخدمة ROSSI.');
  return result;
}

function telegramIdentity(ctx) {
  return {
    telegramId: String(ctx.from.id),
    username: ctx.from.username || '',
    firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ')
  };
}

async function getAccount(ctx) {
  return postJson('account', telegramIdentity(ctx));
}

async function createWebLoginCode(ctx) {
  return postJson('web-code', telegramIdentity(ctx));
}

async function submitPaymentProof(ctx, data) {
  const photo = ctx.message.photo[ctx.message.photo.length - 1];
  const fileUrl = await ctx.telegram.getFileLink(photo.file_id);
  const download = await fetch(fileUrl.href, { signal: AbortSignal.timeout(20_000) });
  if (!download.ok) throw new Error('تعذر تحميل صورة الإيصال من تيليجرام.');
  const bytes = await download.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > 5 * 1024 * 1024) {
    throw new Error('حجم صورة الإيصال غير صالح (الحد الأقصى 5 ميجابايت).');
  }
  const form = new FormData();
  const identity = telegramIdentity(ctx);
  Object.entries({ ...identity, ...data }).forEach(([key, value]) => form.append(key, String(value || '')));
  form.append('proof', new Blob([bytes], { type: 'image/jpeg' }), 'telegram-receipt.jpg');
  const response = await fetch(endpoint('payment-proof'), {
    method: 'POST',
    headers: { 'X-Telegram-Installer-Secret': config.installerSecret },
    body: form,
    signal: AbortSignal.timeout(30_000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'تعذر تسجيل إيصال الدفع.');
  return result;
}

async function deleteSession(ctx, sessionId) {
  return postJson('delete-session', { ...telegramIdentity(ctx), sessionId });
}

async function getAdminSummary(ctx) {
  return postJson('admin-summary', { telegramId: String(ctx.from.id) });
}

async function decidePayment(ctx, action, paymentId) {
  return postJson('payment-decision', {
    telegramId: String(ctx.from.id),
    firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
    action,
    paymentId
  });
}

module.exports = { getAccount, createWebLoginCode, submitPaymentProof, getAdminSummary, decidePayment, deleteSession };
