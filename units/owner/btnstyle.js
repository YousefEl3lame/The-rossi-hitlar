function parseMode(raw) {
  const v = String(raw || '').toLowerCase()
  if (['floating', 'float', 'v2', 'عائم', 'عائمة'].includes(v)) return 'floating'
  if (['interactive', 'normal', 'v1', 'عادي', 'عادية', 'تفاعلي'].includes(v)) return 'interactive'
  return null
}

function parseTarget(raw) {
  const v = String(raw || '').toLowerCase()
  if (['all', 'الكل', 'كله'].includes(v)) return 'all'
  if (['reply', 'quick', 'quickreply', 'رد', 'سريع'].includes(v)) return 'quickReply'
  if (['list', 'select', 'singleselect', 'قائمة', 'اختيار'].includes(v)) return 'singleSelect'
  if (['reset', 'default', 'افتراضي'].includes(v)) return 'reset'
  return null
}

export default {
  id: 'owner.btnstyle',
  category: 'owner',
  description: {
    ar: 'التحكم في نمط أزرار البوت (عائم أو عادي) لأزرار الرد السريع والقوائم المنسدلة',
    en: 'Switch bot button style (floating or interactive) for Quick Reply and Single Select'
  },
  triggers: {
    ar: ['ستايل_الزراير', 'نمط_الزراير', 'ستايل_ازرار'],
    en: ['btnstyle', 'buttonstyle', 'btnmode']
  },
  messages: {
    ar: {
      title: '🎛️ إعدادات نمط الأزرار',
      floating: 'عائم (ButtonV2)',
      interactive: 'عادي (Interactive)',
      panel: [
        'النمط الحالي لأزرار البوت:',
        '• *الرد السريع (Quick Reply):* {quickReply}',
        '• *القوائم المنسدلة (Single Select):* {singleSelect}',
        '',
        'اختر من الأزرار أو اكتب:',
        '`{prefix}ستايل_الزراير [الكل|رد|قائمة] [عائم|عادي]`'
      ].join('\n'),
      updated: '✅ تم تحديث نمط الأزرار وحفظه:\n• *الرد السريع:* {quickReply}\n• *القوائم المنسدلة:* {singleSelect}',
      btnToggleReply: 'الرد السريع ← {next}',
      btnToggleList: 'القوائم ← {next}',
      btnAllFloat: 'تفعيل العائم للكل',
      btnAllNormal: 'إرجاع الكل عادي'
    },
    en: {
      title: '🎛️ Button Style Settings',
      floating: 'Floating (ButtonV2)',
      interactive: 'Standard (Interactive)',
      panel: [
        'Current bot button styles:',
        '• *Quick Reply:* {quickReply}',
        '• *Single Select:* {singleSelect}',
        '',
        'Tap a button or run:',
        '`{prefix}btnstyle [all|reply|list] [floating|interactive]`'
      ].join('\n'),
      updated: '✅ Button styles updated and saved:\n• *Quick Reply:* {quickReply}\n• *Single Select:* {singleSelect}',
      btnToggleReply: 'Quick Reply -> {next}',
      btnToggleList: 'Single Select -> {next}',
      btnAllFloat: 'Set All Floating',
      btnAllNormal: 'Set All Standard'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    const labelOf = (mode) => ctx.t(mode === 'floating' ? 'floating' : 'interactive')
    const target = parseTarget(ctx.args[0])
    const mode = parseMode(ctx.args[1]) || (!target ? parseMode(ctx.args[0]) : null)

    if (target === 'reset') {
      const updated = ctx.sock.resetButtonStyles()
      return await ctx.reply(
        ctx.t('updated', {
          quickReply: labelOf(updated.quickReply),
          singleSelect: labelOf(updated.singleSelect)
        })
      )
    }

    if (mode) {
      const scope = target || 'all'
      const patch = scope === 'all'
        ? { quickReply: mode, singleSelect: mode }
        : { [scope]: mode }
      const updated = ctx.sock.setButtonStyles(patch)
      return await ctx.reply(
        ctx.t('updated', {
          quickReply: labelOf(updated.quickReply),
          singleSelect: labelOf(updated.singleSelect)
        })
      )
    }

    const current = ctx.sock.getButtonStyles()
    const nextReply = current.quickReply === 'floating' ? 'interactive' : 'floating'
    const nextList = current.singleSelect === 'floating' ? 'interactive' : 'floating'
    const bothFloating = current.quickReply === 'floating' && current.singleSelect === 'floating'

    const body = ctx.t('panel', {
      quickReply: labelOf(current.quickReply),
      singleSelect: labelOf(current.singleSelect),
      prefix: ctx.prefix
    })

    await ctx.interactive()
      .setTitle(ctx.t('title'))
      .setBody(body)
      .addReply(ctx.t('btnToggleReply', { next: labelOf(nextReply) }), `${ctx.prefix}btnstyle reply ${nextReply}`)
      .addReply(ctx.t('btnToggleList', { next: labelOf(nextList) }), `${ctx.prefix}btnstyle list ${nextList}`)
      .addReply(
        bothFloating ? ctx.t('btnAllNormal') : ctx.t('btnAllFloat'),
        `${ctx.prefix}btnstyle all ${bothFloating ? 'interactive' : 'floating'}`
      )
      .send(ctx.chat, { quoted: ctx.raw })
  }
}