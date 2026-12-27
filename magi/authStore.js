import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys'

const require = createRequire(import.meta.url)

function openDatabase(dbPath) {
  // 1) المحاولة الأولى: node:sqlite المدمجة (Node 22.5+ / 23 / 24 / 26)
  try {
    const { DatabaseSync } = require('node:sqlite')
    if (typeof DatabaseSync === 'function') {
      return new DatabaseSync(dbPath)
    }
  } catch {
    // غير متوفرة في النسخة الحالية (مثل Node 20)
  }

  // 2) المحاولة الثانية: better-sqlite3 (أو تثبيتها تلقائياً لو مش موجودة)
  let BetterSqlite3
  try {
    BetterSqlite3 = require('better-sqlite3')
  } catch (err) {
    if (err?.code === 'MODULE_NOT_FOUND') {
      console.log('[AuthStore] node:sqlite غير متوفرة — جاري تثبيت better-sqlite3 تلقائياً...')
      execSync('npm install better-sqlite3 --no-save', {
        cwd: process.cwd(),
        stdio: 'inherit'
      })
      BetterSqlite3 = require('better-sqlite3')
    } else {
      throw err
    }
  }

  return new BetterSqlite3(dbPath)
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try { db.exec('ROLLBACK') } catch {}
    throw err
  }
}

export function createAuthStore(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = openDatabase(dbPath)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA busy_timeout = 5000;
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      session_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, key_id)
    ) WITHOUT ROWID;
  `)

  const stmts = {
    get: db.prepare('SELECT value FROM auth_sessions WHERE session_id = ? AND key_id = ?'),
    set: db.prepare(`
      INSERT INTO auth_sessions (session_id, key_id, value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id, key_id) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `),
    del: db.prepare('DELETE FROM auth_sessions WHERE session_id = ? AND key_id = ?'),
    delSession: db.prepare('DELETE FROM auth_sessions WHERE session_id = ?'),
    hasSession: db.prepare("SELECT 1 FROM auth_sessions WHERE session_id = ? AND key_id = 'creds' LIMIT 1"),
    listSessions: db.prepare("SELECT session_id FROM auth_sessions WHERE key_id = 'creds'"),
    exportSession: db.prepare('SELECT key_id, value FROM auth_sessions WHERE session_id = ?')
  }

  return {
    db,
    dbPath,
    hasAuthSession(sessionId) {
      return Boolean(stmts.hasSession.get(String(sessionId)))
    },
    listAuthSessions() {
      return stmts.listSessions.all().map((row) => row.session_id)
    },
    exportAuthSession(sessionId) {
      return stmts.exportSession.all(String(sessionId))
    },
    deleteAuthSession(sessionId) {
      const info = stmts.delSession.run(String(sessionId))
      return Number(info.changes) > 0
    },
    writeRawKey(sessionId, keyId, rawJsonString) {
      stmts.set.run(String(sessionId), String(keyId), rawJsonString, Date.now())
    },
    writeRawKeysBatch(sessionId, entries) {
      const sid = String(sessionId)
      const now = Date.now()
      runInTransaction(db, () => {
        for (const [keyId, raw] of entries) {
          stmts.set.run(sid, keyId, raw, now)
        }
      })
    },
    useSQLiteAuthState(sessionId) {
      const sid = String(sessionId)

      const readData = (keyId) => {
        const row = stmts.get.get(sid, keyId)
        if (!row) return null
        try {
          return JSON.parse(row.value, BufferJSON.reviver)
        } catch {
          return null
        }
      }

      const writeData = (keyId, data) => {
        const json = JSON.stringify(data, BufferJSON.replacer)
        stmts.set.run(sid, keyId, json, Date.now())
      }

      const creds = readData('creds') || initAuthCreds()

      const applyKeyBatch = (data) => {
        const now = Date.now()
        runInTransaction(db, () => {
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id]
              const keyId = `${category}-${id}`
              if (value) {
                stmts.set.run(sid, keyId, JSON.stringify(value, BufferJSON.replacer), now)
              } else {
                stmts.del.run(sid, keyId)
              }
            }
          }
        })
      }

      return {
        state: {
          creds,
          keys: {
            get: async (type, ids) => {
              const result = {}
              for (const id of ids) {
                let value = readData(`${type}-${id}`)
                if (type === 'app-state-sync-key' && value) {
                  value = proto.Message.AppStateSyncKeyData.fromObject(value)
                }
                result[id] = value
              }
              return result
            },
            set: async (data) => {
              applyKeyBatch(data)
            }
          }
        },
        saveCreds: async () => {
          writeData('creds', creds)
        }
      }
    },
    close() {
      try { db.close() } catch {}
    }
  }
}

let defaultStore = null

export function initAuthStore(dbPath) {
  if (defaultStore) return defaultStore.db
  defaultStore = createAuthStore(dbPath)
  return defaultStore.db
}

function ensureReady() {
  if (!defaultStore) {
    throw new Error('AuthStore not initialized. Call initAuthStore(dbPath) first.')
  }
  return defaultStore
}

export function hasAuthSession(sessionId) {
  return ensureReady().hasAuthSession(sessionId)
}

export function listAuthSessions() {
  return ensureReady().listAuthSessions()
}

export function exportAuthSession(sessionId) {
  return ensureReady().exportAuthSession(sessionId)
}

export function deleteAuthSession(sessionId) {
  return ensureReady().deleteAuthSession(sessionId)
}

export function writeRawKey(sessionId, keyId, rawJsonString) {
  return ensureReady().writeRawKey(sessionId, keyId, rawJsonString)
}

export function writeRawKeysBatch(sessionId, entries) {
  return ensureReady().writeRawKeysBatch(sessionId, entries)
}

export function useSQLiteAuthState(sessionId) {
  return ensureReady().useSQLiteAuthState(sessionId)
}

export function closeAuthStore() {
  if (defaultStore) {
    defaultStore.close()
    defaultStore = null
  }
}

export default {
  createAuthStore,
  initAuthStore,
  useSQLiteAuthState,
  hasAuthSession,
  listAuthSessions,
  exportAuthSession,
  deleteAuthSession,
  writeRawKey,
  writeRawKeysBatch,
  closeAuthStore
}
