import fs from 'node:fs'
import path from 'node:path'

const SETTINGS_PATH = path.resolve(process.cwd(), 'data', 'subbot-settings.json')
const VALID_MODES = new Set(['all', 'admin', 'owner'])

let cache = null

function loadSettings() {
  if (cache) return cache
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'))
      cache = parsed && typeof parsed === 'object' ? parsed : {}
      return cache
    }
  } catch {}
  cache = {}
  return cache
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true })
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(cache || {}, null, 2), 'utf8')
  } catch (err) {
    console.error('[SubBotSettings] Save failed:', err.message)
  }
}

function normalizePhone(phone) {
  return String(phone || '').split('@')[0].split(':')[0].replace(/\D/g, '')
}

export function getSubBotMode(phone) {
  const key = normalizePhone(phone)
  if (!key) return 'all'
  const data = loadSettings()
  const mode = data[key]?.mode
  return VALID_MODES.has(mode) ? mode : 'all'
}

export function setSubBotMode(phone, mode) {
  const key = normalizePhone(phone)
  if (!key || !VALID_MODES.has(mode)) return false
  const data = loadSettings()
  data[key] = {
    ...(data[key] || {}),
    mode,
    updatedAt: Date.now()
  }
  saveSettings()
  return true
}

export default {
  getSubBotMode,
  setSubBotMode
}