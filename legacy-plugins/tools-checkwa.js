// Legacy plugin source: account integrity lookup.
// NOTE: This file is preserved as a plugin source and is not wired into the
// current server/commands engine yet. WhatsApp's w:mex query is undocumented.

async function joinandsus(sock, jid) {
  try {
    const queryId = "26204539559207163";
    const res = await sock.query({
      tag: "iq",
      attrs: { to: "s.whatsapp.net", type: "get", xmlns: "w:mex" },
      content: [{
        tag: "query",
        attrs: { query_id: queryId },
        content: Buffer.from(JSON.stringify({
          queryId,
          variables: {
            input: [{
              jid,
              integrity_signals: { dhash: null, use_case: "START_CHAT_CONTEXT" }
            }],
            telemetry: { context: "INTERACTIVE" }
          }
        }))
      }]
    });
    const node = res.content?.find((n) => n.tag === "result");
    const raw = node?.content?.data ?? node?.content;
    if (!raw) return null;
    const { data, errors } = JSON.parse(Buffer.from(raw).toString());
    const signal = data?.xwa2_fetch_wa_users?.[0]?.integrity_signals_info;
    if (errors?.length || !signal) return null;
    return {
      is_suspect: signal.is_suspicious_start_chat ?? null,
      join_time: signal.join_date_ms ?? null,
      is_new: signal.is_new_account ?? null
    };
  } catch (error) {
    console.error("[CHECKWA]", error);
    return "error";
  }
}

const handler = async (m, { conn, text }) => {
  let targetJid;
  if (m.mentionedJid?.[0]) targetJid = m.mentionedJid[0];
  else if (m.quoted?.sender) targetJid = m.quoted.sender;
  else if (text?.trim()) {
    const number = text.replace(/[^0-9]/g, "");
    if (number.length < 7) return m.reply("❌ اكتب رقمًا صحيحًا بكود الدولة (مثال: 2010xxxxxxxx).");
    targetJid = `${number}@s.whatsapp.net`;
  } else targetJid = m.sender;

  await m.reply("⏳ جاري الاستعلام عن الحساب...");
  const info = await joinandsus(conn, targetJid);
  if (info === "error") return m.reply("❌ حصل خطأ أثناء الاستعلام؛ قد يكون استعلام واتساب الداخلي قد تغير.");
  if (!info) return m.reply("❌ لا توجد بيانات متاحة للحساب ده.");

  const formatBool = (value) => value === true ? "نعم ⚠️" : value === false ? "لا ✅" : "غير معروف";
  let message =
    `🔍 *نتيجة الاستعلام عن الحساب*\n\n` +
    `👤 *الحساب:* @${targetJid.split("@")[0]}\n` +
    `🚨 *حساب مشبوه:* ${formatBool(info.is_suspect)}\n` +
    `🆕 *حساب جديد:* ${formatBool(info.is_new)}`;
  if (info.join_time) {
    const date = new Date(Number(info.join_time)).toLocaleString("ar-EG", {
      dateStyle: "medium", timeStyle: "short"
    });
    message += `\n📅 *تاريخ الإنشاء:* ${date}`;
  }
  await conn.sendMessage(m.chat, { text: message, mentions: [targetJid] }, { quoted: m });
};

handler.help = ["استعلام <رقم/منشن/رد>"];
handler.tags = ["tools"];
handler.command = /^(استعلام|فحص|checkwa)$/i;
export default handler;
