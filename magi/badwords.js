import { loadAsset } from './assets.js'

const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u0640]/g
const NON_WORD_KEEP_AR_EN = /[^\u0600-\u06FFa-z0-9\s]/gi

export function normalizeArabic(text) {
  return String(text || '')
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/(.)\1{2,}/g, '$1')
    .replace(NON_WORD_KEEP_AR_EN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeEnglish(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function collapseSpacedLetters(normText) {
  if (!normText) return ''
  return normText
    .replace(/(?:^|\s)([\u0600-\u06FFa-z0-9](?:\s+[\u0600-\u06FFa-z0-9]){2,})(?=\s|$)/gi, (_, group) => {
      return ` ${group.replace(/\s+/g, '')}`
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

let compiledBase = null

function getBaseLists() {
  if (compiledBase) return compiledBase
  const raw = loadAsset('moderation/badwords.json', { ar: [], en: [] })
  const ar = [...new Set((raw?.ar || []).map(normalizeArabic).filter(Boolean))]
  const en = [...new Set((raw?.en || []).map(normalizeEnglish).filter(Boolean))]
  compiledBase = { ar, en }
  return compiledBase
}

export function reloadBadwords() {
  compiledBase = null
  return getBaseLists()
}

function matchArabicPhrase(normText, phrase) {
  if (!normText || !phrase) return false
  return ` ${normText} `.includes(` ${phrase} `)
}

function matchEnglishPhrase(normText, phrase) {
  if (!normText || !phrase) return false
  const rx = new RegExp(`\\b${escapeRegex(phrase)}\\b`, 'i')
  return rx.test(normText)
}

export function findBadWord(text, customWords = []) {
  if (!text || typeof text !== 'string') return null

  const { ar, en } = getBaseLists()
  const normAr = normalizeArabic(text)
  const normEn = normalizeEnglish(text)
  const collapsedAr = collapseSpacedLetters(normAr)
  const collapsedEn = collapseSpacedLetters(normEn)

  for (const word of ar) {
    if (matchArabicPhrase(normAr, word) || matchArabicPhrase(collapsedAr, word)) {
      return word
    }
  }

  for (const word of en) {
    if (matchEnglishPhrase(normEn, word) || matchEnglishPhrase(collapsedEn, word)) {
      return word
    }
  }

  if (Array.isArray(customWords) && customWords.length) {
    for (const rawCustom of customWords) {
      const isArabic = /[\u0600-\u06FF]/.test(rawCustom)
      if (isArabic) {
        const w = normalizeArabic(rawCustom)
        if (w && (matchArabicPhrase(normAr, w) || matchArabicPhrase(collapsedAr, w))) {
          return rawCustom
        }
      } else {
        const w = normalizeEnglish(rawCustom)
        if (w && (matchEnglishPhrase(normEn, w) || matchEnglishPhrase(collapsedEn, w))) {
          return rawCustom
        }
      }
    }
  }

  return null
}

export function containsBadWord(text, customWords = []) {
  return Boolean(findBadWord(text, customWords))
}