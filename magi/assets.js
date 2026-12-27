import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ASSETS_DIR = path.resolve(__dirname, '../assets')
const cache = new Map()

export function loadAsset(relativePath, fallback = null) {
  if (cache.has(relativePath)) return cache.get(relativePath)

  const fullPath = path.join(ASSETS_DIR, relativePath)
  try {
    const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'))
    cache.set(relativePath, data)
    return data
  } catch {
    return fallback
  }
}

export function clearAssetCache(relativePath = null) {
  if (relativePath) cache.delete(relativePath)
  else cache.clear()
}