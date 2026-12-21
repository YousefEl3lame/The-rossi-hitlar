import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { generateId } from '../crypto.ts';
import { isPrivateOrUnsafeHost } from './spotify.ts';

const execFileAsync = promisify(execFile);

const BRAND_LABEL = 'ROSSI &amp; HITLAR';
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

// Simple bounded concurrency queue (max 2 renders simultaneously)
let activeRenders = 0;
const renderWaiters: Array<() => void> = [];

async function withRenderSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeRenders >= 2) {
    await new Promise<void>((resolve) => renderWaiters.push(resolve));
  }
  activeRenders += 1;
  try {
    return await fn();
  } finally {
    activeRenders -= 1;
    const next = renderWaiters.shift();
    if (next) next();
  }
}

function escXml(input: unknown, maxLen = 60): string {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .trim()
    .slice(0, maxLen);
}

export async function fetchSafeAvatarDataUri(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrUnsafeHost(parsed.hostname)) return null;
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'ROSSI-HITLAR-BOT/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const ctype = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!ctype.startsWith('image/')) return null;
    const len = Number.parseInt(res.headers.get('content-length') || '0', 10);
    if (len > MAX_AVATAR_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.byteLength > MAX_AVATAR_BYTES) return null;
    return `data:${ctype};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function renderSvgToPng(svg: string): Promise<Buffer> {
  return withRenderSlot(async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-card-'));
    const svgPath = path.join(workDir, `${generateId('card')}.svg`);
    const pngPath = path.join(workDir, `${generateId('card')}.png`);
    try {
      fs.writeFileSync(svgPath, svg, 'utf8');
      await execFileAsync(
        'ffmpeg',
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', svgPath, '-frames:v', '1', pngPath],
        { timeout: 25_000 },
      );
      const buf = fs.readFileSync(pngPath);
      if (!buf.length) throw new Error('Empty PNG output');
      return buf;
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });
}

function commonDefs(): string {
  return `
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#07070B"/>
        <stop offset="52%" stop-color="#14080C"/>
        <stop offset="100%" stop-color="#2B0810"/>
      </linearGradient>
      <linearGradient id="silverGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#94A3B8"/>
        <stop offset="50%" stop-color="#F1F5F9"/>
        <stop offset="100%" stop-color="#94A3B8"/>
      </linearGradient>
      <linearGradient id="redGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#7F1D1D"/>
        <stop offset="50%" stop-color="#DC2626"/>
        <stop offset="100%" stop-color="#991B1B"/>
      </linearGradient>
      <radialGradient id="redGlow" cx="50%" cy="20%" r="65%">
        <stop offset="0%" stop-color="#DC2626" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="panelBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#16161F" stop-opacity="0.92"/>
        <stop offset="100%" stop-color="#0C0C12" stop-opacity="0.96"/>
      </linearGradient>
    </defs>
  `;
}

export async function renderWantedPosterPng(params: {
  memberName: string;
  caseNumber: string;
  bountyLabel: string;
  chargeLabel: string;
  avatarUrl?: string | null;
}): Promise<Buffer> {
  const avatarData = await fetchSafeAvatarDataUri(params.avatarUrl);
  const name = escXml(params.memberName, 26);
  const caseNo = escXml(params.caseNumber, 24);
  const bounty = escXml(params.bountyLabel, 28);
  const charge = escXml(params.chargeLabel, 42);
  const initial = escXml((params.memberName || 'R').trim().slice(0, 1).toUpperCase(), 2);

  const avatarBlock = avatarData
    ? `<clipPath id="avaClip"><rect x="210" y="210" width="380" height="380" rx="22"/></clipPath>
       <image href="${avatarData}" x="210" y="210" width="380" height="380" preserveAspectRatio="xMidYMid slice" clip-path="url(#avaClip)"/>`
    : `<rect x="210" y="210" width="380" height="380" rx="22" fill="#18121A"/>
       <text x="400" y="455" fill="#E2E8F0" font-size="180" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${initial}</text>`;

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="800" height="1040" viewBox="0 0 800 1040">
    ${commonDefs()}
    <rect width="800" height="1040" fill="url(#bgGrad)"/>
    <rect width="800" height="1040" fill="url(#redGlow)"/>
    <rect x="22" y="22" width="756" height="996" rx="28" fill="none" stroke="url(#silverGrad)" stroke-width="3"/>
    <rect x="38" y="38" width="724" height="964" rx="20" fill="none" stroke="#DC2626" stroke-width="2" stroke-opacity="0.75"/>

    <rect x="220" y="58" width="360" height="36" rx="18" fill="#1F0A0F" stroke="#DC2626" stroke-width="1.5"/>
    <text x="400" y="83" fill="#E2E8F0" font-size="18" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${BRAND_LABEL}</text>

    <text x="400" y="156" fill="#F8FAFC" font-size="68" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans" letter-spacing="8">WANTED</text>
    <text x="400" y="188" fill="#DC2626" font-size="22" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic" direction="rtl">مطلوب للضحك فقط — تصميم ترفيهي</text>

    <rect x="200" y="200" width="400" height="400" rx="28" fill="none" stroke="url(#silverGrad)" stroke-width="4"/>
    ${avatarBlock}
    <g transform="rotate(-14 535 545)">
      <rect x="445" y="518" width="180" height="46" rx="8" fill="#7F1D1D" fill-opacity="0.9" stroke="#FCA5A5" stroke-width="2"/>
      <text x="535" y="549" fill="#FFFFFF" font-size="20" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">TOP FUN</text>
    </g>

    <rect x="90" y="635" width="620" height="190" rx="20" fill="url(#panelBg)" stroke="#475569" stroke-width="1.5"/>
    <text x="400" y="695" fill="#F8FAFC" font-size="38" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${name}</text>
    <text x="400" y="742" fill="#CBD5E1" font-size="22" text-anchor="middle" font-family="Noto Kufi Arabic" direction="rtl">${charge}</text>
    <line x1="150" y1="768" x2="650" y2="768" stroke="#DC2626" stroke-width="2" stroke-opacity="0.7"/>
    <text x="400" y="805" fill="#F1F5F9" font-size="24" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${bounty}</text>

    <rect x="90" y="852" width="620" height="72" rx="14" fill="#12121A" stroke="#DC2626" stroke-width="1.2"/>
    <text x="400" y="896" fill="#CBD5E1" font-size="20" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">CASE FILE: ${caseNo}</text>

    <text x="400" y="968" fill="#94A3B8" font-size="16" text-anchor="middle" font-family="Noto Kufi Arabic" direction="rtl">تصميم ترفيهي لا يمثل أي اتهام حقيقي — ROSSI &amp; HITLAR</text>
  </svg>`;

  return renderSvgToPng(svg);
}

export async function renderRadarPosterPng(params: {
  groupLabel: string;
  todayMessages: number;
  yesterdayMessages: number;
  weekMessages: number;
  prevWeekMessages: number;
  mediaMessages: number;
  peakHourLabel: string;
  topMembers: Array<{ name: string; count: number }>;
}): Promise<Buffer> {
  const maxCount = Math.max(1, ...params.topMembers.map((m) => m.count));
  const bars = params.topMembers
    .slice(0, 5)
    .map((m, idx) => {
      const y = 415 + idx * 62;
      const barW = Math.max(30, Math.round((m.count / maxCount) * 460));
      const safeName = escXml(m.name, 20);
      return `
        <rect x="65" y="${y}" width="870" height="48" rx="12" fill="#12121A" stroke="#334155" stroke-width="1"/>
        <text x="90" y="${y + 31}" fill="#DC2626" font-size="20" font-weight="bold" font-family="DejaVu Sans">#${idx + 1}</text>
        <text x="145" y="${y + 31}" fill="#F1F5F9" font-size="20" font-family="Noto Kufi Arabic, DejaVu Sans">${safeName}</text>
        <rect x="380" y="${y + 13}" width="460" height="22" rx="11" fill="#1E293B"/>
        <rect x="380" y="${y + 13}" width="${barW}" height="22" rx="11" fill="url(#redGrad)"/>
        <text x="915" y="${y + 31}" fill="#E2E8F0" font-size="18" font-weight="bold" text-anchor="end" font-family="DejaVu Sans">${m.count}</text>
      `;
    })
    .join('\n');

  const noMembersMsg =
    params.topMembers.length === 0
      ? `<text x="500" y="540" fill="#94A3B8" font-size="22" text-anchor="middle" font-family="Noto Kufi Arabic">لا توجد رسائل مسجلة بعد في هذا الجروب</text>`
      : '';

  const growthDay = params.todayMessages - params.yesterdayMessages;
  const growthSign = growthDay >= 0 ? `+${growthDay}` : `${growthDay}`;

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="1000" height="790" viewBox="0 0 1000 790">
    ${commonDefs()}
    <rect width="1000" height="790" fill="url(#bgGrad)"/>
    <rect width="1000" height="790" fill="url(#redGlow)"/>
    <rect x="20" y="20" width="960" height="750" rx="26" fill="none" stroke="url(#silverGrad)" stroke-width="2.5"/>

    <text x="65" y="78" fill="#DC2626" font-size="18" font-weight="bold" font-family="DejaVu Sans">GROUP RADAR REPORT</text>
    <text x="935" y="78" fill="#CBD5E1" font-size="18" font-weight="bold" text-anchor="end" font-family="DejaVu Sans">${BRAND_LABEL}</text>
    <text x="65" y="124" fill="#F8FAFC" font-size="38" font-weight="bold" font-family="Noto Kufi Arabic, DejaVu Sans">تقرير مراقبة الجروب — ${escXml(params.groupLabel, 24)}</text>
    <line x1="65" y1="145" x2="935" y2="145" stroke="url(#redGrad)" stroke-width="3"/>

    <rect x="65" y="175" width="202" height="140" rx="18" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="166" y="218" fill="#94A3B8" font-size="18" text-anchor="middle" font-family="Noto Kufi Arabic">اليوم</text>
    <text x="166" y="268" fill="#F8FAFC" font-size="40" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.todayMessages}</text>
    <text x="166" y="298" fill="#DC2626" font-size="16" text-anchor="middle" font-family="DejaVu Sans">vs أمس (${growthSign})</text>

    <rect x="287" y="175" width="202" height="140" rx="18" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="388" y="218" fill="#94A3B8" font-size="18" text-anchor="middle" font-family="Noto Kufi Arabic">آخر 7 أيام</text>
    <text x="388" y="268" fill="#F8FAFC" font-size="40" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.weekMessages}</text>
    <text x="388" y="298" fill="#CBD5E1" font-size="16" text-anchor="middle" font-family="DejaVu Sans">prev: ${params.prevWeekMessages}</text>

    <rect x="509" y="175" width="202" height="140" rx="18" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="610" y="218" fill="#94A3B8" font-size="18" text-anchor="middle" font-family="Noto Kufi Arabic">الوسائط</text>
    <text x="610" y="268" fill="#F8FAFC" font-size="40" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.mediaMessages}</text>
    <text x="610" y="298" fill="#CBD5E1" font-size="16" text-anchor="middle" font-family="DejaVu Sans">media total</text>

    <rect x="731" y="175" width="204" height="140" rx="18" fill="url(#panelBg)" stroke="#DC2626" stroke-width="1.4"/>
    <text x="833" y="218" fill="#94A3B8" font-size="18" text-anchor="middle" font-family="Noto Kufi Arabic">ساعة الذروة</text>
    <text x="833" y="268" fill="#DC2626" font-size="36" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${escXml(params.peakHourLabel, 12)}</text>
    <text x="833" y="298" fill="#CBD5E1" font-size="16" text-anchor="middle" font-family="DejaVu Sans">peak hour</text>

    <text x="65" y="382" fill="#E2E8F0" font-size="24" font-weight="bold" font-family="Noto Kufi Arabic">الأعضاء الأكثر تفاعلاً</text>
    ${bars}
    ${noMembersMsg}

    <text x="500" y="748" fill="#64748B" font-size="15" text-anchor="middle" font-family="Noto Kufi Arabic">إحصائيات حقيقية من الرسائل التي استقبلها البوت فقط — دون تخزين محتوى خاص</text>
  </svg>`;

  return renderSvgToPng(svg);
}

export async function renderBattleCardPng(params: {
  p1Name: string;
  p2Name: string;
  p1Hp: number;
  p2Hp: number;
  winnerName: string;
  rounds: number;
  xpAwarded: number;
}): Promise<Buffer> {
  const hp1 = Math.max(0, Math.min(100, params.p1Hp));
  const hp2 = Math.max(0, Math.min(100, params.p2Hp));

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    ${commonDefs()}
    <rect width="960" height="540" fill="url(#bgGrad)"/>
    <rect width="960" height="540" fill="url(#redGlow)"/>
    <rect x="18" y="18" width="924" height="504" rx="24" fill="none" stroke="url(#silverGrad)" stroke-width="2.5"/>

    <text x="480" y="70" fill="#DC2626" font-size="20" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans" letter-spacing="4">${BRAND_LABEL} • BATTLE ARENA</text>
    <text x="480" y="114" fill="#F8FAFC" font-size="36" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic">نتيجة المبارزة الرسمية</text>

    <rect x="55" y="155" width="350" height="190" rx="20" fill="url(#panelBg)" stroke="#CBD5E1" stroke-width="1.5"/>
    <text x="230" y="218" fill="#F8FAFC" font-size="28" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${escXml(params.p1Name, 18)}</text>
    <rect x="90" y="255" width="280" height="26" rx="13" fill="#1E293B"/>
    <rect x="90" y="255" width="${Math.round((hp1 / 100) * 280)}" height="26" rx="13" fill="url(#redGrad)"/>
    <text x="230" y="316" fill="#CBD5E1" font-size="20" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">HP ${hp1}/100</text>

    <text x="480" y="268" fill="#DC2626" font-size="54" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">VS</text>

    <rect x="555" y="155" width="350" height="190" rx="20" fill="url(#panelBg)" stroke="#CBD5E1" stroke-width="1.5"/>
    <text x="730" y="218" fill="#F8FAFC" font-size="28" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${escXml(params.p2Name, 18)}</text>
    <rect x="590" y="255" width="280" height="26" rx="13" fill="#1E293B"/>
    <rect x="590" y="255" width="${Math.round((hp2 / 100) * 280)}" height="26" rx="13" fill="url(#redGrad)"/>
    <text x="730" y="316" fill="#CBD5E1" font-size="20" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">HP ${hp2}/100</text>

    <rect x="140" y="378" width="680" height="106" rx="18" fill="#1A090E" stroke="#DC2626" stroke-width="2"/>
    <text x="480" y="424" fill="#F8FAFC" font-size="30" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">الفائز: ${escXml(params.winnerName, 22)}</text>
    <text x="480" y="462" fill="#CBD5E1" font-size="20" text-anchor="middle" font-family="DejaVu Sans">ROUNDS: ${params.rounds}  |  REWARD: +${params.xpAwarded} XP</text>
  </svg>`;

  return renderSvgToPng(svg);
}

export async function renderProfileCardPng(params: {
  memberName: string;
  rankTitle: string;
  level: number;
  xp: number;
  nextLevelXp: number;
  messages: number;
  battlesWon: number;
  gamesPlayed: number;
  achievementsCount: number;
  firstSeenLabel: string;
  avatarUrl?: string | null;
}): Promise<Buffer> {
  const avatarData = await fetchSafeAvatarDataUri(params.avatarUrl);
  const progressPct = Math.max(4, Math.min(100, Math.round((params.xp / Math.max(1, params.nextLevelXp)) * 100)));
  const initial = escXml((params.memberName || 'R').trim().slice(0, 1).toUpperCase(), 2);

  const avatarBlock = avatarData
    ? `<clipPath id="pClip"><circle cx="155" cy="215" r="88"/></clipPath>
       <image href="${avatarData}" x="67" y="127" width="176" height="176" preserveAspectRatio="xMidYMid slice" clip-path="url(#pClip)"/>`
    : `<circle cx="155" cy="215" r="88" fill="#1F1016"/>
       <text x="155" y="242" fill="#F1F5F9" font-size="78" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${initial}</text>`;

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="580" viewBox="0 0 960 580">
    ${commonDefs()}
    <rect width="960" height="580" fill="url(#bgGrad)"/>
    <rect width="960" height="580" fill="url(#redGlow)"/>
    <rect x="20" y="20" width="920" height="540" rx="26" fill="none" stroke="url(#silverGrad)" stroke-width="2.5"/>

    <text x="65" y="70" fill="#DC2626" font-size="18" font-weight="bold" font-family="DejaVu Sans">ELITE MEMBER PROFILE</text>
    <text x="895" y="70" fill="#CBD5E1" font-size="18" font-weight="bold" text-anchor="end" font-family="DejaVu Sans">${BRAND_LABEL}</text>

    <circle cx="155" cy="215" r="95" fill="none" stroke="url(#silverGrad)" stroke-width="4"/>
    ${avatarBlock}

    <text x="290" y="175" fill="#F8FAFC" font-size="38" font-weight="bold" font-family="Noto Kufi Arabic, DejaVu Sans">${escXml(params.memberName, 22)}</text>
    <rect x="290" y="198" width="240" height="40" rx="20" fill="#7F1D1D" stroke="#FCA5A5" stroke-width="1"/>
    <text x="410" y="226" fill="#FFFFFF" font-size="20" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic">${escXml(params.rankTitle, 16)}</text>
    <text x="560" y="226" fill="#CBD5E1" font-size="22" font-weight="bold" font-family="DejaVu Sans">LVL ${params.level}</text>

    <text x="290" y="280" fill="#94A3B8" font-size="17" font-family="DejaVu Sans">XP: ${params.xp} / ${params.nextLevelXp} (${progressPct}%)</text>
    <rect x="290" y="294" width="590" height="22" rx="11" fill="#1E293B"/>
    <rect x="290" y="294" width="${Math.round((progressPct / 100) * 590)}" height="22" rx="11" fill="url(#redGrad)"/>

    <rect x="65" y="365" width="195" height="118" rx="16" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="162" y="405" fill="#94A3B8" font-size="17" text-anchor="middle" font-family="Noto Kufi Arabic">الرسائل</text>
    <text x="162" y="454" fill="#F8FAFC" font-size="34" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.messages}</text>

    <rect x="278" y="365" width="195" height="118" rx="16" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="375" y="405" fill="#94A3B8" font-size="17" text-anchor="middle" font-family="Noto Kufi Arabic">فوز المبارزات</text>
    <text x="375" y="454" fill="#DC2626" font-size="34" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.battlesWon}</text>

    <rect x="491" y="365" width="195" height="118" rx="16" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="588" y="405" fill="#94A3B8" font-size="17" text-anchor="middle" font-family="Noto Kufi Arabic">الألعاب</text>
    <text x="588" y="454" fill="#F8FAFC" font-size="34" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.gamesPlayed}</text>

    <rect x="704" y="365" width="191" height="118" rx="16" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    <text x="800" y="405" fill="#94A3B8" font-size="17" text-anchor="middle" font-family="Noto Kufi Arabic">الإنجازات</text>
    <text x="800" y="454" fill="#CBD5E1" font-size="34" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${params.achievementsCount}</text>

    <text x="480" y="528" fill="#64748B" font-size="16" text-anchor="middle" font-family="Noto Kufi Arabic">أول ظهور مسجل: ${escXml(params.firstSeenLabel, 28)} — ROSSI &amp; HITLAR</text>
  </svg>`;

  return renderSvgToPng(svg);
}

export async function renderPersonalityCardPng(params: {
  memberName: string;
  archetypeTitle: string;
  traits: string[];
  scores: Record<string, number>;
}): Promise<Buffer> {
  const entries = Object.entries(params.scores).slice(0, 4);
  const maxVal = Math.max(1, ...entries.map(([, v]) => v));
  const bars = entries
    .map(([label, val], idx) => {
      const y = 260 + idx * 54;
      const w = Math.max(24, Math.round((val / maxVal) * 440));
      return `
        <text x="110" y="${y + 24}" fill="#CBD5E1" font-size="20" font-family="Noto Kufi Arabic, DejaVu Sans">${escXml(label, 16)}</text>
        <rect x="310" y="${y + 4}" width="440" height="24" rx="12" fill="#1E293B"/>
        <rect x="310" y="${y + 4}" width="${w}" height="24" rx="12" fill="url(#redGrad)"/>
        <text x="795" y="${y + 24}" fill="#F8FAFC" font-size="18" font-weight="bold" font-family="DejaVu Sans">${val}</text>
      `;
    })
    .join('\n');

  const traitsLine = escXml(params.traits.slice(0, 3).join(' • '), 60);

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="900" height="580" viewBox="0 0 900 580">
    ${commonDefs()}
    <rect width="900" height="580" fill="url(#bgGrad)"/>
    <rect width="900" height="580" fill="url(#redGlow)"/>
    <rect x="20" y="20" width="860" height="540" rx="26" fill="none" stroke="url(#silverGrad)" stroke-width="2.5"/>

    <text x="450" y="72" fill="#DC2626" font-size="18" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans" letter-spacing="4">${BRAND_LABEL} • PERSONALITY</text>
    <text x="450" y="124" fill="#F8FAFC" font-size="36" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">${escXml(params.memberName, 24)}</text>
    <rect x="210" y="148" width="480" height="52" rx="26" fill="#7F1D1D" stroke="#FCA5A5" stroke-width="1.5"/>
    <text x="450" y="182" fill="#FFFFFF" font-size="26" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic">${escXml(params.archetypeTitle, 28)}</text>

    <text x="450" y="232" fill="#CBD5E1" font-size="19" text-anchor="middle" font-family="Noto Kufi Arabic">${traitsLine}</text>
    ${bars}

    <text x="450" y="520" fill="#94A3B8" font-size="16" text-anchor="middle" font-family="Noto Kufi Arabic">نتيجة ترفيهية فقط وليست تشخيصاً نفسياً أو علمياً — ROSSI &amp; HITLAR</text>
  </svg>`;

  return renderSvgToPng(svg);
}


export async function renderCommandReplyCardPng(params: {
  commandName: string;
  reply: string;
}): Promise<Buffer> {
  const command = escXml(params.commandName.replace(/^\./, ''), 28) || 'COMMAND';
  const rawLines = String(params.reply || '').replace(/\r/g, '').split('\n');
  const lines: string[] = [];
  for (const raw of rawLines) {
    const clean = raw.trim();
    if (!clean) {
      if (lines.length && lines[lines.length - 1] !== '') lines.push('');
      continue;
    }
    for (let i = 0; i < clean.length; i += 58) lines.push(clean.slice(i, i + 58));
  }
  const visible = lines.slice(0, 13);
  if (lines.length > visible.length) visible[visible.length - 1] = visible[visible.length - 1].slice(0, 52) + '…';
  const lineSvg = visible.map((line, index) =>
    '<text x="450" y="' + (250 + index * 25) + '" fill="#E2E8F0" font-size="19" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">' + escXml(line, 62) + '</text>'
  ).join('');
  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="900" height="650" viewBox="0 0 900 650">
    ${commonDefs()}
    <rect width="900" height="650" fill="url(#bgGrad)"/>
    <rect width="900" height="650" fill="url(#redGlow)"/>
    <rect x="20" y="20" width="860" height="610" rx="26" fill="none" stroke="url(#silverGrad)" stroke-width="2.5"/>
    <text x="450" y="76" fill="#CBD5E1" font-size="19" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${BRAND_LABEL}</text>
    <text x="450" y="142" fill="#DC2626" font-size="22" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">COMMAND RESULT</text>
    <rect x="120" y="165" width="660" height="58" rx="18" fill="#1A090E" stroke="#DC2626" stroke-width="1.5"/>
    <text x="450" y="203" fill="#F8FAFC" font-size="29" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">.${command}</text>
    <rect x="65" y="238" width="770" height="340" rx="18" fill="url(#panelBg)" stroke="#475569" stroke-width="1.2"/>
    ${lineSvg}
    <text x="450" y="605" fill="#94A3B8" font-size="15" text-anchor="middle" font-family="DejaVu Sans">ROSSI &amp; HITLAR • OFFICIAL BOT RESPONSE</text>
  </svg>`;
  return renderSvgToPng(svg);
}

export async function renderPersonalizedMenuWelcomePng(params: {
  memberName: string;
}): Promise<Buffer> {
  const memberName = escXml(String(params.memberName || 'FRIEND').trim(), 24) || 'FRIEND';
  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="720" viewBox="0 0 1200 720">
    ${commonDefs()}
    <rect width="1200" height="720" fill="#050A09"/>
    <rect x="18" y="18" width="1164" height="684" rx="42" fill="none" stroke="url(#silverGrad)" stroke-width="3"/>
    <path d="M18 60 Q18 18 60 18 H1140 Q1182 18 1182 60 V112 H18 Z" fill="#8F1D14"/>
    <text x="600" y="78" fill="#FFF7ED" font-size="31" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">ROSSI &amp; HITLAR</text>
    <circle cx="600" cy="335" r="190" fill="#0B1411" stroke="#B88932" stroke-width="3"/>
    <circle cx="600" cy="335" r="174" fill="none" stroke="#E7C66B" stroke-width="1.5" opacity=".8"/>
    <text x="600" y="210" fill="#F8FAFC" font-size="52" font-weight="bold" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">منور بوتي يا</text>
    <text x="600" y="305" fill="#E8C66B" font-size="66" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">${memberName}</text>
    <text x="600" y="390" fill="#F8FAFC" font-size="42" font-weight="bold" text-anchor="middle" font-family="DejaVu Sans">EL ROSSI × HITLAR</text>
    <path d="M360 445 H840" stroke="#B88932" stroke-width="2"/>
    <text x="600" y="510" fill="#E2E8F0" font-size="34" text-anchor="middle" font-family="Noto Kufi Arabic, DejaVu Sans">أهلاً بيك في عالم ROSSI &amp; HITLAR</text>
    <text x="600" y="625" fill="#B88932" font-size="22" text-anchor="middle" font-family="DejaVu Sans">OFFICIAL WHATSAPP BOT</text>
  </svg>`;
  return renderSvgToPng(svg);
}
