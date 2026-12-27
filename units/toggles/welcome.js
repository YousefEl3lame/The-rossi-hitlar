import fs from 'fs'
import path from 'path'
import sharp from 'sharp'

const TEMPLATES = {
  welcome: {
    ar: path.resolve('image/welcome_ar.png'),
    en: path.resolve('image/welcome_en.png')
  },
  bye: {
    ar: path.resolve('image/bye_ar.png'),
    en: path.resolve('image/bye_en.png')
  }
}

// إحداثيات الدائرة الداخلية (نسبة مئوية من أبعاد القالب)
const AVATAR_POS = {
  centerX: 0.297,
  centerY: 0.372,
  diameter: 0.29
}

async function fetchProfileBuffer(sock, jid) {
  try {
    const ppUrl = await sock.profilePictureUrl(jid, 'image')
    if (!ppUrl) return null
    const res = await fetch(ppUrl, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return null
    return Buffer.from(await res.arrayBuffer())
  } catch {
    return null
  }
}

/**
 * توليد كارت الترحيب أو المغادرة
 * @param {object} sock - سوكيت Baileys
 * @param {string} jid - معرف العضو
 * @param {{ type?: 'welcome' | 'bye', lang?: 'ar' | 'en' }} options
 */
export async function generateMemberCard(sock, jid, { type = 'welcome', lang = 'ar' } = {}) {
  const mode = type === 'bye' ? 'bye' : 'welcome'
  const locale = lang === 'en' ? 'en' : 'ar'
  const templatePath = TEMPLATES[mode][locale]

  // لو قالب المغادرة مش موجود لسه يرجع null عشان يبعت نص فقط بدون خطأ
  if (!fs.existsSync(templatePath)) return null

  const base = sharp(templatePath)
  const meta = await base.metadata()
  const width = meta.width || 1024
  const height = meta.height || 1024

  const avatarBuf = await fetchProfileBuffer(sock, jid)
  if (!avatarBuf) {
    return await base.jpeg({ quality: 90 }).toBuffer()
  }

  const size = Math.round(Math.min(width, height) * AVATAR_POS.diameter)
  const left = Math.round(width * AVATAR_POS.centerX - size / 2)
  const top = Math.round(height * AVATAR_POS.centerY - size / 2)

  const circleMask = Buffer.from(
    `<svg width="${size}" height="${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#ffffff"/>
    </svg>`
  )

  const circularAvatar = await sharp(avatarBuf)
    .resize(size, size, { fit: 'cover', position: 'centre' })
    .composite([{ input: circleMask, blend: 'dest-in' }])
    .png()
    .toBuffer()

  return await base
    .composite([{ input: circularAvatar, left, top }])
    .jpeg({ quality: 90 })
    .toBuffer()
}