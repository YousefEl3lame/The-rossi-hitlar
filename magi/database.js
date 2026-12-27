import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Datastore from '@seald-io/nedb'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(ROOT_DIR, 'data')

function escapeKey(key) {
  return String(key).replace(/%/g, '%25').replace(/\./g, '%2E').replace(/\$/g, '%24')
}

function unescapeKey(key) {
  return String(key).replace(/%24/g, '$').replace(/%2E/g, '.').replace(/%25/g, '%')
}

function encodePayload(value) {
  if (Array.isArray(value)) return value.map(encodePayload)
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[escapeKey(k)] = encodePayload(v)
    }
    return out
  }
  return value
}

function decodePayload(value) {
  if (Array.isArray(value)) return value.map(decodePayload)
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[unescapeKey(k)] = decodePayload(v)
    }
    return out
  }
  return value
}

function dbLoad(store) {
  return new Promise((resolve, reject) => {
    store.loadDatabase((err) => (err ? reject(err) : resolve()))
  })
}

function dbFindAll(store) {
  return new Promise((resolve, reject) => {
    store.find({}, (err, docs) => (err ? reject(err) : resolve(docs || [])))
  })
}

function dbUpsert(store, id, data) {
  return new Promise((resolve, reject) => {
    store.update(
      { _id: escapeKey(id) },
      { _id: escapeKey(id), payload: encodePayload(data) },
      { upsert: true },
      (err) => (err ? reject(err) : resolve())
    )
  })
}

function dbRemove(store, id) {
  return new Promise((resolve, reject) => {
    store.remove({ _id: escapeKey(id) }, { multi: true }, (err) => (err ? reject(err) : resolve()))
  })
}

function createReactiveProxy(target, onMutate, seen = new WeakMap()) {
  if (!target || typeof target !== 'object') return target
  if (seen.has(target)) return seen.get(target)

  const proxy = new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver)
      if (value && typeof value === 'object') {
        return createReactiveProxy(value, onMutate, seen)
      }
      return value
    },
    set(obj, prop, value, receiver) {
      const prev = obj[prop]
      const ok = Reflect.set(obj, prop, value, receiver)
      if (ok && prev !== value) onMutate()
      return ok
    },
    deleteProperty(obj, prop) {
      const had = prop in obj
      const ok = Reflect.deleteProperty(obj, prop)
      if (ok && had) onMutate()
      return ok
    }
  })

  seen.set(target, proxy)
  return proxy
}

function defaultUser(name = '') {
  return {
    name,
    lang: null,
    syncRatio: 15,
    syncLastGain: 0,
    commandsUsed: 0,
    premium: false,
    premiumUntil: 0,
    banned: false,
    banReason: '',
    createdAt: Date.now()
  }
}

function defaultChat() {
  return {
    lang: null,
    banned: false,
    welcome: false,
    detect: false,
    welcomeText: '',
    byeText: '',
    promoteText: '',
    demoteText: '',
    antilink: false,
    adminOnly: false,
    autoRespond: true,
    games: true,
    muted: [],
    expiredAt: 0
  }
}

function cleanNumber(value) {
  return String(value || '').split('@')[0].replace(/\D/g, '')
}

class MagiDatabase {
  #stores = {}
  #cache = {
    users: new Map(),
    chats: new Map(),
    settings: new Map(),
    blacklist: new Map(),
    stats: new Map()
  }
  #dirty = {
    users: new Set(),
    chats: new Set(),
    settings: new Set(),
    stats: new Set()
  }
  #proxies = {
    users: new Map(),
    chats: new Map()
  }
  #flushTimer = null
  #flushing = false
  #ready = false

  async init() {
    if (this.#ready) return this
    await fsp.mkdir(DATA_DIR, { recursive: true })

    for (const name of ['users', 'chats', 'settings', 'blacklist', 'stats']) {
      const store = new Datastore({ filename: path.join(DATA_DIR, `${name}.db`) })
      await dbLoad(store)
      store.setAutocompactionInterval(300_000)
      this.#stores[name] = store

      const docs = await dbFindAll(store)
      for (const doc of docs) {
        const key = unescapeKey(doc._id)
        if (name === 'users' && (key.includes('@newsletter') || key === 'status@broadcast')) continue
        if (name === 'chats' && (key.includes('@newsletter') || key === 'status@broadcast')) continue
        this.#cache[name].set(key, decodePayload(doc.payload || {}))
      }
    }

    this.#flushTimer = setInterval(() => {
      this.flush().catch(() => {})
    }, 15_000)

    this.#ready = true
    return this
  }

  #wrap(bucket, id, rawObj) {
    if (this.#proxies[bucket].has(id)) return this.#proxies[bucket].get(id)
    const proxy = createReactiveProxy(rawObj, () => {
      this.#dirty[bucket].add(id)
    })
    this.#proxies[bucket].set(id, proxy)
    return proxy
  }

  peekUser(jid) {
    if (!jid) return null
    return this.#cache.users.get(jid) || null
  }

  getUser(jid, name = '') {
    if (!jid || jid.includes('@newsletter') || jid === 'status@broadcast') {
      return defaultUser(name)
    }
    let record = this.#cache.users.get(jid)
    if (!record) {
      record = defaultUser(name)
      this.#cache.users.set(jid, record)
      this.#dirty.users.add(jid)
    } else {
      const defaults = defaultUser(name)
      let patched = false
      for (const [k, v] of Object.entries(defaults)) {
        if (!(k in record)) {
          record[k] = v
          patched = true
        }
      }
      if (name && (!record.name || /^\d+$/.test(record.name))) {
        record.name = name
        patched = true
      }
      if (patched) this.#dirty.users.add(jid)
    }
    return this.#wrap('users', jid, record)
  }

  getChat(jid) {
    if (!jid || jid.includes('@newsletter') || jid === 'status@broadcast') {
      return defaultChat()
    }
    let record = this.#cache.chats.get(jid)
    if (!record) {
      record = defaultChat()
      this.#cache.chats.set(jid, record)
      this.#dirty.chats.add(jid)
    } else {
      const defaults = defaultChat()
      let patched = false
      for (const [k, v] of Object.entries(defaults)) {
        if (!(k in record)) {
          record[k] = v
          patched = true
        }
      }
      if (patched) this.#dirty.chats.add(jid)
    }
    return this.#wrap('chats', jid, record)
  }

  getSetting(key, fallback = null) {
    if (!this.#cache.settings.has(key)) return fallback
    return this.#cache.settings.get(key).value
  }

  setSetting(key, value) {
    this.#cache.settings.set(key, { value, updatedAt: Date.now() })
    this.#dirty.settings.add(key)
    return value
  }

  isBlacklisted(jidOrNumber) {
    const num = cleanNumber(jidOrNumber)
    if (!num) return false
    return this.#cache.blacklist.has(num)
  }

  async addBlacklist(jidOrNumber, reason = '') {
    const num = cleanNumber(jidOrNumber)
    if (!num) return false
    const entry = { number: num, reason, addedAt: Date.now() }
    this.#cache.blacklist.set(num, entry)
    await dbUpsert(this.#stores.blacklist, num, entry)
    return true
  }

  async removeBlacklist(jidOrNumber) {
    const num = cleanNumber(jidOrNumber)
    if (!num) return false
    this.#cache.blacklist.delete(num)
    await dbRemove(this.#stores.blacklist, num)
    return true
  }

  listBlacklist() {
    return Array.from(this.#cache.blacklist.values())
  }

  recordCommandStat(unitId) {
    if (!unitId) return
    const current = this.#cache.stats.get(unitId) || { total: 0, lastUsed: 0 }
    current.total += 1
    current.lastUsed = Date.now()
    this.#cache.stats.set(unitId, current)
    this.#dirty.stats.add(unitId)
  }

  getStats() {
    return Object.fromEntries(this.#cache.stats.entries())
  }

  getCounts() {
    return {
      users: this.#cache.users.size,
      chats: this.#cache.chats.size,
      blacklist: this.#cache.blacklist.size
    }
  }

  async flush() {
    if (!this.#ready || this.#flushing) return
    this.#flushing = true
    try {
      const jobs = []
      for (const bucket of ['users', 'chats', 'settings', 'stats']) {
        const pending = Array.from(this.#dirty[bucket])
        this.#dirty[bucket].clear()
        for (const id of pending) {
          const data = this.#cache[bucket].get(id)
          if (!data) continue
          jobs.push(dbUpsert(this.#stores[bucket], id, data))
        }
      }
      if (jobs.length > 0) {
        await Promise.all(jobs)
      }
    } finally {
      this.#flushing = false
    }
  }

  async close() {
    if (this.#flushTimer) {
      clearInterval(this.#flushTimer)
      this.#flushTimer = null
    }
    await this.flush()
  }
}

const instance = new MagiDatabase()

export async function initDatabase() {
  return await instance.init()
}

export async function flushDatabase() {
  return await instance.close()
}

export const peekUser = (jid) => instance.peekUser(jid)
export const getUser = (jid, name) => instance.getUser(jid, name)
export const getChat = (jid) => instance.getChat(jid)
export const getSetting = (key, fallback) => instance.getSetting(key, fallback)
export const setSetting = (key, value) => instance.setSetting(key, value)
export const isBlacklisted = (jidOrNumber) => instance.isBlacklisted(jidOrNumber)
export const addBlacklist = (jidOrNumber, reason) => instance.addBlacklist(jidOrNumber, reason)
export const removeBlacklist = (jidOrNumber) => instance.removeBlacklist(jidOrNumber)
export const listBlacklist = () => instance.listBlacklist()
export const recordCommandStat = (unitId) => instance.recordCommandStat(unitId)
export const getStats = () => instance.getStats()
export const getCounts = () => instance.getCounts()
export default instance