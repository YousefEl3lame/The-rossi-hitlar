import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { defineUnit } from '../../magi/unit.js'

const execAsync = promisify(exec)
const MAX_OUTPUT = 3500
const TIMEOUT_MS = 30_000

export default defineUnit({
  id: 'owner.shell',
  category: 'owner',
  description: {
    ar: 'تنفيذ أوامر مباشرة في تيرمينال السيرفر (الكونسول) وعرض المخرجات',
    en: 'Execute shell commands directly in the server console and return the output'
  },
  access: {
    role: 'owner',
    scope: 'any',
    cooldown: 0
  },
  actions: {
    run: {
      triggers: {
        ar: ['شيل', 'كونسول', 'تيرمينال'],
        en: ['exec', 'sh', 'bash', 'term']
      }
    }
  },
  messages: {
    ar: {
      usage: 'اكتب الأمر المراد تنفيذه في الكونسول.\nمثال: {prefix}{command} ls -la image/',
      doneEmpty: '✅ تم التنفيذ بنجاح (لا يوجد مخرجات).',
      truncated: '\n\n... [تم قص باقي المخرجات]'
    },
    en: {
      usage: 'Provide a console command to execute.\nExample: {prefix}{command} ls -la image/',
      doneEmpty: '✅ Executed successfully (no output).',
      truncated: '\n\n... [output truncated]'
    }
  },
  async execute(ctx) {
    const command = String(ctx.text || '').trim()
    if (!command) {
      return ctx.reply(ctx.t('usage', { prefix: ctx.prefix, command: ctx.command }))
    }

    await ctx.react('⏳').catch(() => {})

    try {
      const { stdout, stderr } = await execAsync(command, {
        timeout: TIMEOUT_MS,
        maxBuffer: 1024 * 1024 * 5
      })

      const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
      if (!combined) {
        await ctx.react('✅').catch(() => {})
        return ctx.reply(ctx.t('doneEmpty'))
      }

      const out = combined.length > MAX_OUTPUT
        ? `${combined.slice(0, MAX_OUTPUT)}${ctx.t('truncated')}`
        : combined

      await ctx.react('✅').catch(() => {})
      return ctx.reply(`\`\`\`\n${out}\n\`\`\``, { raw: true })
    } catch (err) {
      const errOut = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim()
      const out = errOut.length > MAX_OUTPUT
        ? `${errOut.slice(0, MAX_OUTPUT)}${ctx.t('truncated')}`
        : errOut

      await ctx.react('❌').catch(() => {})
      return ctx.reply(`\`\`\`\n${out}\n\`\`\``, { raw: true })
    }
  }
})
