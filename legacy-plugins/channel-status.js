// Legacy plugin source: WhatsApp newsletter/channel status publisher.
// IMPORTANT: Uses undocumented WhatsApp w:mex/status protocol and Baileys
// internals. This file is not enabled by the current server command engine.
// Validate every protocol/API against the installed Baileys version before use.

import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import * as Baileys from "@whiskeysockets/baileys";

const {
  proto, generateWAMessage, generateWAMessageFromContent,
  normalizeMessageContent, getBinaryNodeChild, getBinaryNodeChildren,
  DEFAULT_CONNECTION_CONFIG = {}
} = Baileys;

const encodeNewsletterMsg = Baileys.encodeNewsletterMessage ||
  ((message) => proto.Message.encode(message).finish());
const isNewsletterJid = Baileys.isJidNewsletter ||
  ((jid) => typeof jid === "string" && jid.endsWith("@newsletter"));
const genMsgId = Baileys.generateMessageIDV2 || Baileys.generateMessageID ||
  (() => "3EB0" + crypto.randomBytes(9).toString("hex").toUpperCase());
const SERVER_ACK_STATUS = Baileys.WAMessageStatus?.SERVER_ACK ?? 2;
const NEWSLETTER_STATUS_TYPE = proto.StatusAttribution?.Type?.NEWSLETTER_STATUS ?? 9;

const MEDIA_PATHS = {
  image: "/newsletter/newsletter-image",
  video: "/newsletter/newsletter-video",
  gif: "/newsletter/newsletter-video",
  audio: "/newsletter/newsletter-audio",
  ptt: "/newsletter/newsletter-audio",
  document: "/newsletter/newsletter-document",
  sticker: "/newsletter/newsletter-image",
  "thumbnail-link": "/newsletter/newsletter-thumbnail-link"
};
const noop = () => {};
const fallbackLogger = {
  level: "silent", trace: noop, debug: noop, info: noop, warn: noop,
  error: noop, fatal: noop, child: () => fallbackLogger
};
const safeLogger = typeof DEFAULT_CONNECTION_CONFIG?.logger?.child === "function"
  ? DEFAULT_CONNECTION_CONFIG.logger : fallbackLogger;

async function getAdminChannels(conn) {
  const response = await conn.query({
    tag: "iq",
    attrs: { type: "get", xmlns: "w:mex", to: "s.whatsapp.net" },
    content: [{
      tag: "query", attrs: { query_id: "6388546374527196" },
      content: Buffer.from(JSON.stringify({ variables: {} }))
    }]
  });
  const raw = getBinaryNodeChild(response, "result")?.content?.toString();
  const parsed = JSON.parse(raw || "{}");
  const list = parsed?.data?.xwa2_newsletter_subscribed || [];
  if (!Array.isArray(list)) return [];
  return list.filter((channel) =>
    ["ADMIN", "OWNER"].includes(String(channel?.viewer_metadata?.role || "").toUpperCase())
  ).map((channel) => ({
    id: channel.id,
    name: channel.thread_metadata?.name?.text || channel.id,
    role: channel.viewer_metadata?.role || "ADMIN"
  }));
}

async function getMediaConn(sock, forceRefresh = false) {
  if (typeof sock.refreshMediaConn === "function") return sock.refreshMediaConn(forceRefresh);
  const response = await sock.query({
    tag: "iq",
    attrs: { type: "set", xmlns: "w:m", to: "s.whatsapp.net" },
    content: [{ tag: "media_conn", attrs: {} }]
  });
  const node = getBinaryNodeChild(response, "media_conn");
  const hosts = (getBinaryNodeChildren ? getBinaryNodeChildren(node, "host") : [])
    .map((host) => ({ hostname: host.attrs?.hostname })).filter((host) => host.hostname);
  return { auth: node?.attrs?.auth, hosts };
}

function postRawFile(url, input, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const isBuffer = Buffer.isBuffer(input);
    let contentLength;
    if (isBuffer) contentLength = input.length;
    else if (typeof input === "string") {
      try { contentLength = fs.statSync(input).size; } catch {}
    }
    const headers = {
      "Content-Type": "application/octet-stream",
      Origin: "https://web.whatsapp.com",
      ...(contentLength !== undefined ? { "Content-Length": contentLength } : {})
    };
    const request = https.request(url, { method: "POST", headers, timeout: timeoutMs }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        try { resolve(JSON.parse(body)); } catch { resolve(undefined); }
      });
    });
    request.on("timeout", () => request.destroy(new Error("انتهى وقت رفع الميديا للسيرفر")));
    request.on("error", reject);
    if (isBuffer) request.end(input);
    else if (typeof input === "string") {
      const stream = fs.createReadStream(input);
      stream.on("error", (error) => request.destroy(error));
      stream.pipe(request);
    } else if (input && typeof input.pipe === "function") {
      input.on("error", (error) => request.destroy(error));
      input.pipe(request);
    } else request.destroy(new Error("تنسيق ملف الميديا غير مدعوم للرفع"));
  });
}

async function uploadNewsletterMedia(sock, fileInput, options) {
  const mediaPath = MEDIA_PATHS[options.mediaType];
  if (!mediaPath) throw new Error(`نوع الميديا غير مدعوم للقنوات: ${options.mediaType}`);
  const token = encodeURIComponent(String(options.fileEncSha256B64 || "")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  let uploadInfo = await getMediaConn(sock, false);
  let refreshed = false;
  let lastError;
  for (const host of uploadInfo?.hosts || []) {
    try {
      const auth = encodeURIComponent(uploadInfo.auth || "");
      const url = `https://${host.hostname}${mediaPath}/${token}?auth=${auth}&token=${token}&server_thumb_gen=1`;
      const result = await postRawFile(url, fileInput, options.timeoutMs || 45000);
      if (result?.url || result?.direct_path || result?.handle) {
        return {
          mediaUrl: result.url, directPath: result.direct_path,
          handle: result.handle ?? result.media_id ?? result.mediaId ?? result.fbid,
          meta_hmac: result.meta_hmac, fbid: result.fbid, ts: result.ts
        };
      }
      lastError = new Error(`رد غير متوقع من السيرفر: ${JSON.stringify(result)}`);
      if (!refreshed) { uploadInfo = await getMediaConn(sock, true); refreshed = true; }
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("فشل رفع الميديا على جميع سيرفرات واتساب");
}

function getStatusMediaType(message) {
  const content = normalizeMessageContent ? normalizeMessageContent(message) : message;
  if (content?.imageMessage) return "image";
  if (content?.videoMessage) return content.videoMessage.gifPlayback ? "gif" : "video";
  if (content?.audioMessage) return "audio";
  return undefined;
}

function waitForStatusServerId(sock, { jid, messageId, timeoutMs = 8000 }) {
  let settle;
  const promise = new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.ws?.off?.("CB:status", onStatus);
      resolve(value);
    };
    const onStatus = (node) => {
      if (node?.tag !== "status") return;
      const attrs = node.attrs || {};
      if (jid && attrs.from && attrs.from !== jid) return;
      if (messageId && attrs.id && attrs.id !== messageId) return;
      const id = attrs.server_id !== undefined ? Number(attrs.server_id) : undefined;
      if (Number.isFinite(id)) finish(id);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    sock.ws?.on?.("CB:status", onStatus);
    settle = finish;
  });
  promise.cancel = () => settle?.(undefined);
  return promise;
}

async function sendNewsletterStatus(sock, jid, content, options = {}) {
  if (!isNewsletterJid(jid)) throw new TypeError("المعرف ليس لقناة واتساب (@newsletter)");
  const userJid = sock.authState?.creds?.me?.id || sock.user?.id;
  if (!userJid) throw new Error("البوت غير متصل بشكل صحيح");
  let mediaHandle;
  const upload = async (filePath, uploadOptions) => {
    const result = await uploadNewsletterMedia(sock, filePath, uploadOptions);
    if (result?.handle) mediaHandle = result.handle;
    return result;
  };
  const contentWithAttr = {
    ...content,
    contextInfo: {
      statusAttributions: [{ type: NEWSLETTER_STATUS_TYPE }],
      featureEligibilities: { canBeReshared: true },
      ...(content?.contextInfo || {})
    }
  };
  const messageId = options.messageId || genMsgId(userJid);
  const fullMessage = await generateWAMessage(jid, contentWithAttr, {
    logger: safeLogger, userJid, upload,
    mediaCache: DEFAULT_CONNECTION_CONFIG.mediaCache,
    options: DEFAULT_CONNECTION_CONFIG.options, messageId
  });
  const mediaType = getStatusMediaType(fullMessage.message);
  if (mediaType && !mediaHandle) throw new Error("فشل الحصول على معرف رفع الميديا من سيرفر القنوات");
  const attrs = { to: jid, id: fullMessage.key.id, type: mediaType ? "media" : "text" };
  if (mediaType) attrs.media_id = String(mediaHandle);
  const node = {
    tag: "status", attrs,
    content: [{
      tag: "plaintext", attrs: mediaType ? { mediatype: mediaType } : {},
      content: encodeNewsletterMsg(fullMessage.message)
    }]
  };
  const echoPromise = waitForStatusServerId(sock, {
    jid, messageId: fullMessage.key.id, timeoutMs: options.serverIdTimeoutMs ?? 8000
  });
  const ackPromise = sock.waitForMessage(fullMessage.key.id, options.ackTimeoutMs ?? 20000);
  let response;
  try { await sock.sendNode(node); response = await ackPromise; }
  catch (error) { echoPromise.cancel(); throw error; }
  if (!response) { echoPromise.cancel(); throw new Error("انتهى وقت انتظار رد سيرفر واتساب (ACK Timeout)"); }
  const ackAttrs = response.attrs || {};
  if (ackAttrs.error) {
    echoPromise.cancel();
    const code = String(ackAttrs.error);
    const hint = ["401", "403", "not-authorized", "forbidden"].includes(code)
      ? " — تأكد أن البوت أدمن وأن القناة تدعم حالات القنوات" : "";
    throw new Error(`رفض واتساب النشر (${code})${hint}`);
  }
  const echoedId = await echoPromise;
  const ackId = ackAttrs.server_id !== undefined ? Number(ackAttrs.server_id) : undefined;
  const serverId = Number.isFinite(ackId) ? ackId : echoedId;
  fullMessage.status = SERVER_ACK_STATUS;
  fullMessage.newsletterStatusServerId = serverId;
  return { fullMsg: fullMessage, serverId, ack: ackAttrs };
}

const SESSION_TTL_MS = 5 * 60 * 1000;
const pendingSessions = new Map();
const latestUserToken = new Map();

function createSession({ chat, sender, channels, payload, mediaLabel }) {
  const token = crypto.randomBytes(3).toString("hex");
  const userKey = `${chat}:${sender}`;
  const oldToken = latestUserToken.get(userKey);
  if (oldToken) {
    const oldSession = pendingSessions.get(oldToken);
    if (oldSession?.timer) clearTimeout(oldSession.timer);
    pendingSessions.delete(oldToken);
  }
  const timer = setTimeout(() => {
    pendingSessions.delete(token);
    if (latestUserToken.get(userKey) === token) latestUserToken.delete(userKey);
  }, SESSION_TTL_MS);
  const session = { token, chat, sender, channels, payload, mediaLabel, busy: false, timer };
  pendingSessions.set(token, session);
  latestUserToken.set(userKey, token);
  return session;
}

function clearSession(session) {
  if (!session) return;
  clearTimeout(session.timer);
  pendingSessions.delete(session.token);
  const key = `${session.chat}:${session.sender}`;
  if (latestUserToken.get(key) === session.token) latestUserToken.delete(key);
}

async function publishToChannel(conn, message, session, channelIndex) {
  const channel = session.channels[channelIndex];
  if (!channel) return message.reply("❌ رقم القناة غير صحيح.");
  if (session.busy) return;
  session.busy = true;
  await conn.sendMessage(message.chat, { react: { text: "⏳", key: message.key } }).catch(() => {});
  try {
    const { serverId, fullMsg } = await sendNewsletterStatus(conn, channel.id, session.payload);
    clearSession(session);
    await conn.sendMessage(message.chat, { react: { text: "✅", key: message.key } }).catch(() => {});
    if (serverId !== undefined) {
      return message.reply(
        `✅ *تم نشر الحالة في القناة بنجاح*\n\n• *القناة:* ${channel.name}\n• *النوع:* ${session.mediaLabel}\n• *معرف الحالة:* ${serverId}`
      );
    }
    return message.reply(
      `⚠️ *تم إرسال الطلب دون خطأ، لكن لم يرجع معرف نشر (server_id)*\n\n• *القناة:* ${channel.name}\n• *النوع:* ${session.mediaLabel}\n• *ID:* ${fullMsg?.key?.id || "-"}`
    );
  } catch (error) {
    session.busy = false;
    console.error("[channel-status]", error);
    await conn.sendMessage(message.chat, { react: { text: "❌", key: message.key } }).catch(() => {});
    return message.reply(`❌ *فشل نشر الحالة على (${channel.name}):*\n${error.message || error}`);
  }
}

async function sendChannelPicker(conn, message, session, prefix, command) {
  const listText = session.channels.map((channel, index) =>
    `${index + 1}. *${channel.name}* (${channel.role === "OWNER" ? "مالك" : "أدمن"})`
  ).join("\n");
  const bodyText =
    `📢 *اختر القناة لنشر الحالة عليها*\n\n• *النوع:* ${session.mediaLabel}\n• *عدد القنوات المتاحة:* ${session.channels.length}\n\n${listText}\n\n_أرسل رقم القناة خلال 5 دقائق._`;
  await message.reply(bodyText);
}

const handler = async (m, { conn, text, usedPrefix, command }) => {
  const rawText = (text || "").trim();
  const publishMatch = rawText.match(/^--pub\s+([a-f0-9]+)\s+(\d+)$/i);
  if (publishMatch) {
    const [, token, index] = publishMatch;
    const session = pendingSessions.get(token);
    if (!session) return m.reply("⌛ انتهت صلاحية الجلسة، أعد إرسال الأمر.");
    if (session.sender !== m.sender) return m.reply("⚠️ هذا الاختيار خاص بمن طلب الأمر فقط.");
    return publishToChannel(conn, m, session, Number(index));
  }

  const quoted = m.quoted || m;
  const mime = (quoted.msg || quoted).mimetype || quoted.mediaType || "";
  const isImage = /image/i.test(mime);
  const isVideo = /video/i.test(mime);
  const isAudio = /audio/i.test(mime);
  const textContent = rawText || (!isImage && !isVideo && !isAudio ? (m.quoted?.text || "").trim() : "");
  if (!isImage && !isVideo && !isAudio && !textContent) {
    return m.reply(
      `📢 *نشر حالة في قنوات واتساب*\n\n• *نص:* ${usedPrefix + command} النص هنا\n• *صورة / فيديو / صوت:* رد على الميديا بالأمر مع إمكانية إضافة كابشن\n\n_سيعرض البوت القنوات التي لديه صلاحية أدمن فيها._`
    );
  }
  await conn.sendMessage(m.chat, { react: { text: "🔍", key: m.key } }).catch(() => {});
  try {
    const channels = await getAdminChannels(conn);
    if (!channels.length) {
      await conn.sendMessage(m.chat, { react: { text: "❌", key: m.key } }).catch(() => {});
      return m.reply("❌ البوت ليس أدمن أو مالكًا في أي قناة حاليًا.");
    }
    let payload;
    let mediaLabel;
    if (isImage || isVideo || isAudio) {
      const buffer = await quoted.download();
      if (!buffer?.length) throw new Error("فشل تحميل الميديا");
      if (isImage) { payload = { image: buffer, caption: rawText }; mediaLabel = "صورة"; }
      else if (isVideo) {
        const gif = Boolean(quoted.msg?.gifPlayback);
        payload = { video: buffer, caption: rawText, ...(gif ? { gifPlayback: true } : {}) };
        mediaLabel = gif ? "GIF" : "فيديو";
      } else {
        payload = { audio: buffer, mimetype: mime || "audio/mp4", ptt: Boolean(quoted.msg?.ptt) };
        mediaLabel = "صوت";
      }
    } else {
      payload = { text: textContent, backgroundColor: "#1f2c34", font: 1 };
      mediaLabel = "نص";
    }
    const session = createSession({ chat: m.chat, sender: m.sender, channels, payload, mediaLabel });
    await sendChannelPicker(conn, m, session, usedPrefix, command);
  } catch (error) {
    console.error("[channel-status]", error);
    await conn.sendMessage(m.chat, { react: { text: "❌", key: m.key } }).catch(() => {});
    return m.reply(`❌ *حدث خطأ:*\n${error.message || error}`);
  }
};

handler.before = async function (m) {
  const text = (m.text || "").trim();
  if (!/^\d+$/.test(text)) return false;
  const key = `${m.chat}:${m.sender}`;
  const token = latestUserToken.get(key);
  if (!token) return false;
  const session = pendingSessions.get(token);
  if (!session) return false;
  const index = Number(text) - 1;
  if (index < 0 || index >= session.channels.length) return false;
  await publishToChannel(this, m, session, index);
  return true;
};

handler.help = ["حالة_قناة [نص / رد على صورة أو فيديو أو صوت]"];
handler.tags = ["owner"];
handler.command = /^(حالة_قناة|حاله_قناه|ستوري_قناة|chstatus|nlstatus)$/i;
handler.owner = true;
export default handler;
