import { GoogleGenAI } from '@google/genai';
import { getEnvConfig } from '../config.ts';

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

function getAiClient(): GoogleGenAI | null {
  const { geminiApiKey } = getEnvConfig();
  if (!geminiApiKey) return null;
  if (cachedClient && cachedKey === geminiApiKey) return cachedClient;
  cachedKey = geminiApiKey;
  cachedClient = new GoogleGenAI({
    apiKey: geminiApiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedClient;
}

export function isAiConfigured(): boolean {
  return Boolean(getEnvConfig().geminiApiKey);
}

export async function runTextAiPrompt(params: {
  prompt: string;
  systemInstruction?: string;
}): Promise<{ ok: true; text: string } | { ok: false; reason: 'unconfigured' | 'error'; message: string }> {
  const client = getAiClient();
  if (!client) {
    return {
      ok: false,
      reason: 'unconfigured',
      message:
        'هذه الوظيفة تحتاج إلى تفعيل مفتاح GEMINI_API_KEY في إعدادات السيرفر. لم يتم خصم أي رصيد من حصتك.',
    };
  }

  try {
    const interaction = await client.interactions.create({
      model: 'gemini-4-hydrogen',
      input: params.prompt,
      system_instruction:
        params.systemInstruction ||
        'أنت مساعد ذكي داخل منصة ROSSI & HITLAR باللغة العربية. أجب بدقة واختصار ووضوح دون حشو.',
      store: false,
    });
    const text = (interaction.output_text || '').trim();
    if (!text) {
      return {
        ok: false,
        reason: 'error',
        message: 'لم يُرجع نموذج الذكاء الاصطناعي نصاً لهذه الرسالة. لم يتم خصم أي رصيد من حصتك.',
      };
    }
    return { ok: true, text };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'خطأ غير متوقع';
    return {
      ok: false,
      reason: 'error',
      message: `تعذر إتمام طلب الذكاء الاصطناعي حالياً (${msg.slice(0, 140)}). لم يتم خصم أي رصيد من حصتك.`,
    };
  }
}
