import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import chokidar from 'chokidar'
import { defineUnit, isUnit, normalizeToken } from './unit.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const UNITS_DIR = path.join(ROOT_DIR, 'units')

const unitsByFile = new Map()
const unitsById = new Map()
const triggerIndex = new Map()
const triggersByLang = new Map()
const passiveUnits = new Set()

let watcher = null

function levenshtein(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  const curr = new Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]
  }
  return prev[b.length]
}

function rebuildIndices() {
  unitsById.clear()
  triggerIndex.clear()
  triggersByLang.clear()
  passiveUnits.clear()

  for (const unit of unitsByFile.values()) {
    if (unit.disabled) continue
    unitsById.set(unit.id, unit)

    if (unit.hooks?.passive) {
      passiveUnits.add(unit)
    }

    for (const [actionName, actionDef] of Object.entries(unit.actions || {})) {
      for (const [lang, tokens] of Object.entries(actionDef.triggers || {})) {
        if (!triggersByLang.has(lang)) triggersByLang.set(lang, new Set())
        const langBucket = triggersByLang.get(lang)
        for (const token of tokens) {
          triggerIndex.set(token, { unit, action: actionName, lang })
          if (!unit.hidden) langBucket.add(token)
        }
      }
    }
  }
}

async function loadUnitFile(filePath) {
  try {
    const url = `${pathToFileURL(filePath).href}?v=${Date.now()}`
    const mod = await import(url)
    const raw = mod.default
    if (!raw || typeof raw !== 'object') return false
    const unit = isUnit(raw) ? raw : defineUnit(raw)
    if (!isUnit(unit)) return false
    unitsByFile.set(filePath, unit)
    return true
  } catch (err) {
    console.error(`[Loader Error] ${path.relative(ROOT_DIR, filePath)}:`, err.message)
    return false
  }
}

async function scanDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return
  const entries = await fsp.readdir(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      await scanDirectory(fullPath)
    } else if (entry.name.endsWith('.js')) {
      await loadUnitFile(fullPath)
    }
  }
}

export async function initUnits() {
  await fsp.mkdir(UNITS_DIR, { recursive: true })
  unitsByFile.clear()
  await scanDirectory(UNITS_DIR)
  rebuildIndices()

  if (!watcher) {
    watcher = chokidar.watch(UNITS_DIR, {
      ignored: /(^|[/\\])\../,
      ignoreInitial: true,
      depth: 10
    })

    const onReload = async (filePath) => {
      if (!filePath.endsWith('.js')) return
      await loadUnitFile(filePath)
      rebuildIndices()
    }

    watcher.on('add', onReload)
    watcher.on('change', onReload)
    watcher.on('unlink', (filePath) => {
      if (!filePath.endsWith('.js')) return
      unitsByFile.delete(filePath)
      rebuildIndices()
    })
  }

  return {
    units: unitsById.size,
    triggers: triggerIndex.size
  }
}

export function resolveTrigger(rawToken) {
  const token = normalizeToken(rawToken)
  if (!token) return null
  return triggerIndex.get(token) || null
}

export function suggestTrigger(rawToken, lang = 'ar') {
  const token = normalizeToken(rawToken)
  if (!token || token.length < 2) return null

  const candidates = new Set([
    ...(triggersByLang.get(lang) || []),
    ...(triggersByLang.get('en') || []),
    ...(triggersByLang.get('any') || [])
  ])

  const maxDistance = token.length <= 4 ? 1 : 2
  let best = null
  let bestDist = maxDistance + 1

  for (const candidate of candidates) {
    if (Math.abs(candidate.length - token.length) > maxDistance) continue
    const dist = levenshtein(token, candidate)
    if (dist > 0 && dist < bestDist) {
      bestDist = dist
      best = candidate
    }
  }

  return best
}

export function getUnitById(id) {
  return unitsById.get(id) || null
}

export function getAllUnits() {
  return Array.from(unitsById.values())
}

export function getPassiveUnits() {
  return Array.from(passiveUnits)
}

export function getUnitsByCategory() {
  const grouped = new Map()
  for (const unit of unitsById.values()) {
    if (unit.hidden) continue
    if (!grouped.has(unit.category)) grouped.set(unit.category, [])
    grouped.get(unit.category).push(unit)
  }
  return grouped
}

export default {
  initUnits,
  resolveTrigger,
  suggestTrigger,
  getUnitById,
  getAllUnits,
  getPassiveUnits,
  getUnitsByCategory
}