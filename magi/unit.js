export const UNIT_SYMBOL = Symbol.for('rei.magi.unit')

export function normalizeToken(value) {
  return String(value || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
}

function normalizeTriggerMap(raw) {
  const out = {}
  if (!raw) return out
  if (Array.isArray(raw)) {
    const cleaned = [...new Set(raw.map(normalizeToken).filter(Boolean))]
    if (cleaned.length) out.any = cleaned
    return out
  }
  if (typeof raw === 'string') {
    const clean = normalizeToken(raw)
    if (clean) out.any = [clean]
    return out
  }
  if (typeof raw === 'object') {
    for (const [lang, list] of Object.entries(raw)) {
      const items = Array.isArray(list) ? list : [list]
      const cleaned = [...new Set(items.map(normalizeToken).filter(Boolean))]
      if (cleaned.length) out[lang.toLowerCase()] = cleaned
    }
  }
  return out
}

function normalizeActions(spec) {
  const actions = {}
  if (spec.actions && typeof spec.actions === 'object') {
    for (const [actionName, cfg] of Object.entries(spec.actions)) {
      if (!cfg) continue
      const triggers = normalizeTriggerMap(cfg.triggers ?? cfg)
      if (Object.keys(triggers).length === 0) continue
      actions[actionName] = {
        name: actionName,
        triggers,
        args: cfg.args || '',
        description: cfg.description || null
      }
    }
  } else if (spec.triggers) {
    const triggers = normalizeTriggerMap(spec.triggers)
    if (Object.keys(triggers).length > 0) {
      actions.default = {
        name: 'default',
        triggers,
        args: spec.args || '',
        description: spec.description || null
      }
    }
  }
  return actions
}

export function defineUnit(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new TypeError('Unit definition must be an object')
  }
  if (!spec.id || typeof spec.id !== 'string') {
    throw new TypeError('Unit definition requires a string id')
  }
  if (typeof spec.execute !== 'function' && typeof spec.hooks?.passive !== 'function') {
    throw new TypeError(`Unit "${spec.id}" requires an execute function or passive hook`)
  }

  const access = {
    scope: spec.access?.scope || 'all',
    role: spec.access?.role || 'user',
    botAdmin: Boolean(spec.access?.botAdmin),
    premium: Boolean(spec.access?.premium),
    cooldown: spec.access?.cooldown ?? null
  }

  const unit = {
    [UNIT_SYMBOL]: true,
    id: spec.id.trim(),
    category: String(spec.category || 'general').toLowerCase(),
    hidden: Boolean(spec.hidden),
    disabled: Boolean(spec.disabled),
    description: spec.description || null,
    usage: spec.usage || null,
    access,
    actions: normalizeActions(spec),
    messages: spec.messages && typeof spec.messages === 'object' ? spec.messages : {},
    hooks: {
      before: typeof spec.hooks?.before === 'function' ? spec.hooks.before : null,
      after: typeof spec.hooks?.after === 'function' ? spec.hooks.after : null,
      passive: typeof spec.hooks?.passive === 'function' ? spec.hooks.passive : null
    },
    execute: typeof spec.execute === 'function' ? spec.execute : null
  }

  return Object.freeze(unit)
}

export function isUnit(candidate) {
  return Boolean(candidate && typeof candidate === 'object' && candidate[UNIT_SYMBOL] === true)
}

export function getPrimaryTrigger(unit, lang = 'en') {
  const actions = Object.values(unit.actions || {})
  if (!actions.length) return ''
  const first = actions[0].triggers
  return (
    first[lang]?.[0] ||
    first.en?.[0] ||
    first.ar?.[0] ||
    first.any?.[0] ||
    Object.values(first)[0]?.[0] ||
    ''
  )
}

export function getLocalizedField(field, lang = 'en') {
  if (!field) return ''
  if (typeof field === 'string') return field
  if (typeof field === 'object') {
    return field[lang] || field.en || field.ar || Object.values(field)[0] || ''
  }
  return ''
}