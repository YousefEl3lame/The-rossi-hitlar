import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';

const BOT_NAME = '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹';
const CHANNEL_URL = 'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336';
const BANNER_URL = 'https://files.catbox.moe/placeholder.jpg'; // ضع رابط صورة مباشر هنا

const SECTIONS = [
    {
        id: 's1',
        title: '1. الإدارة والتشغيل والفحص',
        commands: ['معلومات البوت', 'تفعيل البوت', 'إيقاف البوت', 'vip', 'حسابي', 'status', 'تسجيل', 'menu', 'ربط الألعاب', 'تنصيب', 'فحص السرعة', 'تعطيل الأوامر', 'معلومات الأمر', 'سمات الأمر', 'تغيير اللغة', 'موضع الرسائل', 'رتب البوت', 'معلومات البوت', 'ترتيب المجموعة', 'وداع المجموعة', 'فحص الاشتراك'],
    },
    {
        id: 's2',
        title: '2. إدارة الجروبات والحماية',
        commands: ['منشن', 'طرد', 'حظر', 'حظر برقم', 'تنزيل', 'تفعيل', 'قفل', 'فتح', 'حذف', 'إلغاء التحذير', 'براءة', 'المنع السريع', 'مراقب', 'تثبيت', 'إزالة', 'تأكيد', 'إدارات', 'إزالة الرابط', 'ربط الجروب', 'تعيين الاسم', 'تعيين الوصف', 'رزق', 'منع', 'تثبيت', 'كتم', 'فك الكتم', 'حماية المجموعة', 'معلومات الأعضاء'],
    },
    {
        id: 's3',
        title: '3. التحميل والميديا والملصقات',
        commands: ['ملصق', 'ملصق متحرك', 'ملصق صوتي', 'صورة', 'كارة', 'تصميم', 'فيديو', 'يوتيوب', 'فيديو يوتيوب', 'تيك توك', 'إنستا', 'صوتيات', 'تصوير فوري', 'بوميرانج', 'ملصق نص', 'تحسين', 'إزالة', 'إزالة الخلفية', 'معالجة فيديو', 'توصية', 'باركود', 'قراءة', 'باركود', 'أغاني', 'استخراج'],
    },
    {
        id: 's4',
        title: '4. الذكاء الاصطناعي والبحث',
        commands: ['شات', 'تلخيص', 'ترجمة', 'كتابة مقال', 'تدقيق كود', 'تحليل بيانات', 'أفكار', 'عصائر', 'أداة', 'إذاعة', 'رد', 'احترافي', 'ويكي', 'تفسير حلم', 'تلخيص اجتماع', 'وضع متقدم'],
    },
    {
        id: 's5',
        title: '5. نظام الألعاب والمنافسات',
        commands: ['أكمل', 'حروف', 'رسم مغفي', 'تخمين رقم', 'قرعة', 'أسئلة كنا به', 'الارتقاء في تحدي', 'الرياضة', 'مراجعة', 'تحدي', 'عجلة الحظ', 'نرد', 'تعليمة', 'كلمة مشفرة', 'أكمل الجمل', 'قاطع', 'المتصدرين'],
    },
    {
        id: 's6',
        title: '6. نظام RPG والمغامرات',
        commands: ['بطل', 'تعدين', 'صيد', 'مغامرة', 'قتال', 'مكافآت يومية', 'مكافآت أسبوعية', 'متجر الأبطال', 'شراء', 'حقيبة', 'تجهيز درع', 'تطوير سلاح', 'مستودع', 'علاج', 'مرافق', 'ترقية غنيمة', 'ترتيب الأبطال', 'قائمة الوحوش'],
    },
    {
        id: 's7',
        title: '7. الأدوات اليومية والمحولات',
        commands: ['حاسب', 'تحويل عملة', 'تحويل تاريخ', 'توقيت', 'طقس', 'اختصار رابط', 'كلمة سر', 'تخزين', 'ملف', 'تفسير', 'حذف حروف', 'تحويل وحدة', 'نسخة ملونة', 'تذكير', 'كبسولة زمنية', 'تحديد'],
    },
    {
        id: 's8',
        title: '8. المحتوى الديني والأذكار',
        commands: ['قرآن', 'أذكار الصباح', 'أذكار المساء', 'دعاء', 'حديث', 'مواقيت الصلاة', 'تسبيح', 'أسماء الله', 'قصة صحابي', 'تفسير آية'],
    },
    {
        id: 's9',
        title: '9. الترفيه والاقتباسات والنصوص',
        commands: ['نكتة', 'حكمة', 'شعر', 'اقتباس', 'ألغاز حقيقية', 'بحرين', 'ديكارتي', 'سخريات', 'زوجتي', 'نطاق', 'تمنيات', 'توافق', 'تقييم', 'نصيحة اليوم'],
    },
    {
        id: 's10',
        title: '10. الخصوصية والحساب والإعدادات',
        commands: ['تعطيل', 'حماية الحساب', 'طلبات الاشتراك', 'دعم', 'قوة', 'قوانين كبار المطورين', 'تطوير', 'إشعاراتي', 'محظوراتي'],
    },
    {
        id: 's11',
        title: '11. أوامر المطور والمالك OWNER',
        commands: ['كشف أمر', 'إجراء', 'إذاعة جروبات', 'دعم', 'بوتات', 'إضافات المنصة', 'المشتركين', 'طلبات المعلمة', 'حظر حساب', 'قفل حساب', 'إضافة', 'إعادة تشغيل', 'فحص النظام', 'دعم الأمان', 'حالة التشغيل', 'تليجرام'],
    },
    {
        id: 's12',
        title: '12. نظام الاقتصاد والألعاب الجماعي',
        commands: ['فلوس', 'بونص', 'تحويل', 'تحويل نقل', 'استثمار', 'محتوى', 'ضرائب', 'ترتيب', 'مهام', 'ربح', 'أرباحي', 'متجر', 'حقيبتي', 'بيع', 'هدية', 'تخمين', 'صندوق', 'ملخص'],
    },
    {
        id: 's13',
        title: '13. الأنظمة المتقدمة للجروبات والمناسبات',
        commands: ['مراقبة', 'مطلوب', 'مبادرة', 'ما هذا', 'كشف', 'تخصيص', 'ملف', 'الأحاطة', 'مزاد', 'سينيمايو'],
    },
    {
        id: 's14',
        title: '14. فحص الجروبات',
        commands: ['نت'],
    },
    {
        id: 's15',
        title: '15. إضافة الجروبات (مضاف حديثاً)',
        commands: ['ارزع'],
    },
];

const sendInteractive = async (conn, jid, { body, footer, imageUrl, buttons, quoted }) => {
    let imageMessage;
    if (imageUrl && typeof conn.prepareMessageMedia === 'function' && conn.waUploadToServer) {
        try {
            const media = await conn.prepareMessageMedia(
                { image: { url: imageUrl } },
                { upload: conn.waUploadToServer }
            );
            imageMessage = media?.imageMessage;
        } catch (e) {
            console.error('Banner upload failed:', e);
        }
    }

    const msgContent = {
        viewOnceMessage: {
            message: {
                messageContextInfo: {
                    deviceListMetadata: {},
                    deviceListMetadataVersion: 2,
                },
                interactiveMessage: proto.Message.InteractiveMessage.create({
                    header: imageMessage
                        ? proto.Message.InteractiveMessage.Header.create({
                              hasMediaAttachment: true,
                              imageMessage,
                          })
                        : undefined,
                    body: proto.Message.InteractiveMessage.Body.create({ text: body }),
                    footer: proto.Message.InteractiveMessage.Footer.create({ text: footer || BOT_NAME }),
                    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                        buttons: buttons.map((b) => ({
                            name: b.name,
                            buttonParamsJson: JSON.stringify(b.params),
                        })),
                    }),
                }),
            },
        },
    };

    const prepared = generateWAMessageFromContent(jid, msgContent, { quoted });
    await conn.relayMessage(jid, prepared.message, { messageId: prepared.key.id });
};

const handler = async (m, { conn, args, usedPrefix }) => {
    const mode = (args[0] || '').toLowerCase();

    if (mode === 'section') {
        const sec = SECTIONS.find((s) => s.id === args[1]);
        if (!sec) return m.reply('❌ القسم غير موجود.');

        // كل صف يرسل الأمر الحقيقي إلى معالج البوت عند اختياره.
        // تحويل المسافات إلى underscore يحافظ على صيغة الأوامر المستخدمة في القائمة.
        const commandRows = sec.commands.map((label) => {
            const commandName = String(label).trim().replace(/^\\./, '').replace(/\\s+/g, '_');
            return {
                title: `.${commandName}`.slice(0, 24),
                description: `تشغيل أمر ${commandName}`.slice(0, 72),
                id: `${usedPrefix}${commandName}`,
            };
        });

        // تقسيم الأوامر إلى مجموعات صغيرة لتوافق قوائم واتساب التفاعلية.
        const commandSections = [];
        for (let i = 0; i < commandRows.length; i += 10) {
            commandSections.push({
                title: commandRows.length > 10
                    ? `${sec.title.slice(0, 18)} • ${Math.floor(i / 10) + 1}`
                    : sec.title.slice(0, 24),
                rows: commandRows.slice(i, i + 10),
            });
        }

        const body =
            `*[ ❖ ${BOT_NAME} ❖ ]*\\n\\n` +
            `❖ [ 📁 *${sec.title}* ]\\n` +
            `❖ *عدد الأوامر:* ${sec.commands.length}\\n\\n` +
            `👇 افتح «اختيار الأمر» واضغط على الأمر لتنفيذه مباشرة.`;

        return sendInteractive(conn, m.chat, {
            body,
            footer: BOT_NAME,
            imageUrl: BANNER_URL,
            quoted: m,
            buttons: [
                {
                    name: 'single_select',
                    params: {
                        title: '⚡ اختر الأمر لتنفيذه',
                        sections: commandSections,
                    },
                },
                {
                    name: 'quick_reply',
                    params: { display_text: '↩️ رجوع للأقسام', id: `${usedPrefix}اوامر sections` },
                },
                {
                    name: 'quick_reply',
                    params: { display_text: '🏠 القائمة الرئيسية', id: `${usedPrefix}اوامر` },
                },
            ],
        });
    }

    if (mode === 'sections') {
        const rows = SECTIONS.map((s) => ({
            title: s.title,
            description: `${s.commands.length} أمر`,
            id: `${usedPrefix}اوامر section ${s.id}`,
        }));

        const body =
            `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
            `❖ [ 📁 *الأقسام والأوامر* ]\n` +
            `❖ *عدد الأقسام:* ${SECTIONS.length}\n` +
            `❖ افتح القائمة واختار القسم`;

        return sendInteractive(conn, m.chat, {
            body,
            footer: BOT_NAME,
            imageUrl: BANNER_URL,
            quoted: m,
            buttons: [
                {
                    name: 'single_select',
                    params: {
                        title: '📂 اختر القسم',
                        sections: [{ title: `${BOT_NAME} SECTIONS`, rows }],
                    },
                },
                {
                    name: 'quick_reply',
                    params: { display_text: '⚡ أمر .ارزع مباشرة', id: `${usedPrefix}ارزع` },
                },
            ],
        });
    }

    const now = new Date();
    const mainBody =
        `*[ ❖ ${BOT_NAME} COMMAND CENTER ❖ ]*\n\n` +
        `✦ *SECTIONS:* ${SECTIONS.length}\n` +
        `✦ *DATE:* ${now.toLocaleDateString('en-GB')}\n` +
        `✦ *TIME:* ${now.toTimeString().slice(0, 8)}\n\n` +
        `❖ تم إضافة *ارزع* في القسم رقم *15*.`;

    return sendInteractive(conn, m.chat, {
        body: mainBody,
        footer: BOT_NAME,
        imageUrl: BANNER_URL,
        quoted: m,
        buttons: [
            {
                name: 'quick_reply',
                params: { display_text: '📁 الأقسام', id: `${usedPrefix}اوامر sections` },
            },
            {
                name: 'quick_reply',
                params: { display_text: '⚡ .ارزع', id: `${usedPrefix}ارزع` },
            },
            {
                name: 'cta_url',
                params: { display_text: '📢 القناة', url: CHANNEL_URL, merchant_url: CHANNEL_URL },
            },
        ],
    });
};

handler.command = ['اوامر', 'أوامر', 'menu'];
export default handler;
