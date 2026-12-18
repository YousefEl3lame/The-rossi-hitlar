import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getEnvConfig } from '../config.ts';
import { detectImageMimeByMagicBytes } from '../crypto.ts';

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const SAFE_FILENAME_RE = /^[a-f0-9-]{36}\.(jpg|png|webp)$/;

export function savePaymentProofBuffer(buffer: Buffer): { filename: string; mime: string } {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('ملف إثبات الدفع فارغ.');
  }
  if (buffer.length > MAX_PROOF_BYTES) {
    throw new Error('حجم الصورة يتجاوز الحد الأقصى المسموح به (5 ميجابايت).');
  }
  const detected = detectImageMimeByMagicBytes(buffer);
  if (!detected) {
    throw new Error('صيغة الصورة غير مدعومة. يرجى رفع صورة PNG أو JPG أو WEBP صالحة.');
  }

  const { uploadsDir } = getEnvConfig();
  fs.mkdirSync(uploadsDir, { recursive: true });

  const filename = `${crypto.randomUUID()}.${detected.ext}`;
  const resolved = path.resolve(uploadsDir, filename);
  if (!resolved.startsWith(uploadsDir + path.sep)) {
    throw new Error('مسار تخزين غير صالح.');
  }

  fs.writeFileSync(resolved, buffer, { mode: 0o600 });
  return { filename, mime: detected.mime };
}

export function resolvePaymentProofPath(filename: string): string | null {
  if (!filename || !SAFE_FILENAME_RE.test(filename)) return null;
  const { uploadsDir } = getEnvConfig();
  const resolved = path.resolve(uploadsDir, filename);
  if (!resolved.startsWith(uploadsDir + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function readPaymentProofBuffer(filename: string): Buffer | null {
  const fullPath = resolvePaymentProofPath(filename);
  if (!fullPath) return null;
  return fs.readFileSync(fullPath);
}

export function removePaymentProofFile(filename: string): void {
  const fullPath = resolvePaymentProofPath(filename);
  if (fullPath) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore missing file
    }
  }
}
