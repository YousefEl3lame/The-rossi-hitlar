import fs from 'node:fs'
import path from 'node:path'

const BUILTIN_LOCALES = {
  ar: {
    guard: {
      banned: 'تم حظرك من استخدام البوت.',
      ownerOnly: 'هذا الأمر مخصص للمطور فقط.',
      groupOnly: 'هذا الأمر يعمل داخل الجروبات فقط.',
      privateOnly: 'هذا الأمر يعمل في المحادثات الخاصة فقط.',
      adminOnly: 'هذا الأمر مخصص لمشرفي الجروب فقط.',
      botAdmin: 'يجب ترقية البوت لمشرف أولاً لتنفيذ هذا الأمر.',
      premiumOnly: 'هذا الأمر مخصص للمشتركين المميزين فقط.',
      cooldown: 'يرجى الانتظار *{seconds}* ثانية قبل استخدام الأمر مجدداً.',
      didYouMean: 'أمر غير معروف. هل تقصد: *{suggestion}* ؟',
      error: 'حدث خطأ غير متوقع أثناء تنفيذ الأمر.'
    },
    group: {
      welcome: 'أهلاً بك {user} في *{group}*.',
      bye: 'غادر {user} المجموعة.',
      promote: 'تمت ترقية {user} إلى مشرف.',
      demote: 'تم سحب الإشراف من {user}.',
      antilinkWarn: 'يُمنع إرسال الروابط هنا يا {name}.',
      blacklistKick: 'تم طرد عضو مدرج في القائمة السوداء.'
    }
  },
  en: {
    guard: {
      banned: 'You are banned from using this bot.',
      ownerOnly: 'This command is restricted to the bot owner.',
      groupOnly: 'This command can only be used in groups.',
      privateOnly: 'This command can only be used in private chat.',
      adminOnly: 'This command is restricted to group admins.',
      botAdmin: 'Please promote the bot to admin first.',
      premiumOnly: 'This command is for premium users only.',
      cooldown: 'Please wait *{seconds}s* before reusing this command.',
      didYouMean: 'Unknown command. Did you mean *{suggestion}*?',
      error: 'An unexpected error occurred while running this command.'
    },
    group: {
      welcome: 'Welcome {user} to *{group}*.',
      bye: '{user} has left the group.',
      promote: '{user} has been promoted to admin.',
      demote: '{user} has been demoted from admin.',
      antilinkWarn: 'Links are not allowed here, {name}.',
      blacklistKick: 'A blacklisted user was removed.'
    }
  }
}

let supported = ['ar', 'en']
let defaultLang = 'ar'
const dictionaries = new Map()

function deepMerge(base, override) {
  const out = { ...base }
  for (const [k, v] of Object.entries(override || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
      out[k] = deepMerge(out[k], v)
    } else {
      out[k] = v
    }
  }
  return out
}

function interpolate(template, vars) {
  if (!vars || typeof vars !== 'object') return template
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
    name in vars && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : match
  )
}

function lookup(dict, key) {
  if (!dict) return undefined
  if (typeof dict[key] === 'string') return dict[key]
  let cur = dict
  for (const part of String(key).split('.')) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) return undefined
    cur = cur[part]
  }
  return typeof cur === 'string' ? cur : undefined
}

export async function initI18n(kernel) {
  const cfgLangs = kernel?.config?.languages
  supported = Array.isArray(cfgLangs?.supported) && cfgLangs.supported.length ? cfgLangs.supported : ['ar', 'en']
  defaultLang = supported.includes(cfgLangs?.default) ? cfgLangs.default : 'ar'

  const localesDir = path.resolve(process.cwd(), 'locales')
  dictionaries.clear()

  for (const code of supported) {
    let merged = BUILTIN_LOCALES[code] || {}
    const filePath = path.join(localesDir, `${code}.json`)
    if (fs.existsSync(filePath)) {
      try {
        const external = JSON.parse(fs.readFileSync(filePath, 'utf8'))
        merged = deepMerge(merged, external)
      } catch {}
    }
    dictionaries.set(code, merged)
  }
}

export function isSupported(code) {
  return supported.includes(String(code || '').toLowerCase())
}

export function getSupported() {
  return [...supported]
}

export function resolveLanguage({ user, chat } = {}) {
  const userLang = String(user?.lang || '').toLowerCase()
  if (isSupported(userLang)) return userLang

  const chatLang = String(chat?.lang || '').toLowerCase()
  if (isSupported(chatLang)) return chatLang

  return defaultLang
}

export function translate(lang, key, vars = {}) {
  const code = isSupported(lang) ? lang : defaultLang
  const raw =
    lookup(dictionaries.get(code), key) ??
    lookup(dictionaries.get(defaultLang), key) ??
    lookup(dictionaries.get('en'), key) ??
    key
  return interpolate(raw, vars)
}

export function createTranslator(lang) {
  const code = isSupported(lang) ? lang : defaultLang
  const fn = (key, vars = {}) => translate(code, key, vars)
  fn.lang = code
  return fn
}

export default {
  initI18n,
  isSupported,
  getSupported,
  resolveLanguage,
  translate,
  createTranslator
}