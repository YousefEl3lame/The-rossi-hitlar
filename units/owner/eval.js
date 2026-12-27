import { format } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(__dirname)

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

class CustomArray extends Array {
  constructor(...args) {
    if (typeof args[0] === 'number') return super(Math.min(args[0], 10000))
    return super(...args)
  }
}

export default {
  id: 'owner.eval',
  category: 'owner',
  description: {
    ar: 'تنفيذ أكواد JavaScript مباشرة (للمطور فقط)',
    en: 'Execute JavaScript code directly (Owner only)'
  },
  triggers: {
    ar: ['تنفيذ', 'ايفال'],
    en: ['eval', 'ev', '>', '=>']
  },
  messages: {
    ar: {
      help: [
        '⚡ *تنفيذ الأكواد (Eval)*',
        '',
        '• *تنفيذ عادي:* `{prefix}eval console.log(123)`',
        '• *إرجاع النتيجة:* `{prefix}=> 2 + 2`',
        '• *مثال فحص:* `{prefix}=> Object.keys(ctx)`'
      ].join('\n')
    },
    en: {
      help: [
        '⚡ *Code Execution (Eval)*',
        '',
        '• *Execute:* `{prefix}eval console.log(123)`',
        '• *Return result:* `{prefix}=> 2 + 2`',
        '• *Inspect ctx:* `{prefix}=> Object.keys(ctx)`'
      ].join('\n')
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    if (!ctx.isOwner) return

    const rawInput = String(ctx.text || ctx.args?.join(' ') || '').trim()
    if (!rawInput) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix }))
    }

    const isReturnCmd = ctx.command === '=>' || rawInput.startsWith('=>')
    const cleanCode = rawInput.replace(/^=>\s*/, '').trim()
    const code = isReturnCmd ? `return (${cleanCode})` : cleanCode

    let output
    let printCount = 15
    const f = { exports: {} }

    const print = (...args) => {
      if (--printCount < 1) return
      console.log(...args)
      return ctx.reply(format(...args))
    }

    try {
      const exec = new AsyncFunction(
        'print',
        'ctx',
        'm',
        'msg',
        'sock',
        'conn',
        'require',
        'Array',
        'process',
        'args',
        'module',
        'exports',
        code
      )

      output = await exec.call(
        ctx.sock,
        print,
        ctx,
        ctx.msg || ctx.raw,
        ctx.msg || ctx.raw,
        ctx.sock,
        ctx.sock,
        require,
        CustomArray,
        process,
        ctx.args || [],
        f,
        f.exports
      )
    } catch (err) {
      output = err
    }

    const formatted = format(output)
    const text = formatted.length > 4000
      ? formatted.slice(0, 3950) + '\n\n... [تم اختصار الباقي]'
      : formatted

    await ctx.reply('```\n' + text + '\n```')
  }
}