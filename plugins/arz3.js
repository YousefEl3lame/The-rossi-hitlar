const handler = async (m, { conn, args, usedPrefix, command }) => {
    const groupsData = await conn.groupFetchAllParticipating();
    const groupIds = Object.keys(groupsData);

    if (!args[0]) {
        let listMsg = '*📋 قائمة الجروبات المتاحة:*\n\n';
        groupIds.forEach((id, index) => {
            const group = groupsData[id];
            const memberCount = Array.isArray(group.participants) ? group.participants.length : 0;
            listMsg += `*${index + 1}.* ${group.subject} — 👥 *${memberCount}* عضو\n`;
        });
        listMsg += `\n*للتنفيذ اكتب:* ${usedPrefix + command} [رقم الجروب]`;
        return m.reply(listMsg);
    }

    const selectedIndex = parseInt(args[0], 10) - 1;
    if (isNaN(selectedIndex) || selectedIndex < 0 || selectedIndex >= groupIds.length) {
        return m.reply('❌ رقم الجروب غير صحيح، اختار رقم من القائمة.');
    }

    const targetGroupId = groupIds[selectedIndex];
    const targetGroup = groupsData[targetGroupId];
    const targetGroupName = targetGroup.subject;
    const targetMembersCount = Array.isArray(targetGroup.participants) ? targetGroup.participants.length : 0;

    const confirmWord = (args[1] || '').toLowerCase();
    const isConfirmed = confirmWord === 'تاكيد' || confirmWord === 'تأكيد';

    if (!isConfirmed) {
        return m.reply(
            `⚠️ *تحذير شديد قبل الاستخدام:*\n` +
            `الرقم *هياخد بان (Ban)* غالباً عند محاولة إضافة *450 رقم* عشوائي إلى جروب *${targetGroupName}* (الحالي: 👥 ${targetMembersCount} عضو)، وقد يتوقف الحساب مؤقتاً أو نهائياً.\n\n` +
            `لتأكيد التنفيذ على مسؤوليتك اكتب:\n` +
            `*${usedPrefix + command} ${args[0]} تاكيد*`
        );
    }

    const numbersToAdd = getRandomNumbers(450);
    await m.reply(`⏳ تم التأكيد. جاري إضافة *${numbersToAdd.length}* رقم إلى جروب: *${targetGroupName}*...`);

    const batchSize = 15;
    for (let i = 0; i < numbersToAdd.length; i += batchSize) {
        const batch = numbersToAdd.slice(i, i + batchSize);
        try {
            await conn.groupParticipantsUpdate(targetGroupId, batch, 'add');
        } catch (err) {
            console.log('خطأ في إضافة دفعة:', err);
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
    }

    return m.reply(`✅ انتهت محاولة إضافة الـ 450 رقم في جروب *${targetGroupName}*.`);
};

handler.command = ['ارزع'];
handler.group = false;
handler.admin = false;

export default handler;
