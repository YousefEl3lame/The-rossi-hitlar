import { getDb, writeSystemLog } from '../db.ts';

interface WindowEntry {
  timestamps: number[];
}

const buckets = new Map<string, WindowEntry>();
const MAX_BUCKETS = 10_000;

function pruneBuckets(nowMs: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, entry] of buckets.entries()) {
    const latest = entry.timestamps[entry.timestamps.length - 1] ?? 0;
    if (nowMs - latest > 3_600_000) {
      buckets.delete(key);
    }
  }
}

export function peekSlidingWindow(
  bucketKey: string,
  limit: number,
  windowMs: number,
  nowMs: number = Date.now(),
): { count: number; remaining: number; resetInMs: number } {
  const entry = buckets.get(bucketKey);
  if (!entry) {
    return { count: 0, remaining: Math.max(0, limit), resetInMs: 0 };
  }
  const cutoff = nowMs - windowMs;
  const fresh = entry.timestamps.filter((t) => t > cutoff);
  entry.timestamps = fresh;
  const count = fresh.length;
  const resetInMs = count >= limit && fresh.length > 0 ? Math.max(1000, fresh[0] + windowMs - nowMs) : 0;
  return { count, remaining: Math.max(0, limit - count), resetInMs };
}

export function consumeSlidingWindow(params: {
  bucketKey: string;
  limit: number;
  windowMs: number;
  userId?: string | null;
  scope: string;
  logOnBlock?: boolean;
  nowMs?: number;
}): { allowed: boolean; count: number; remaining: number; resetInMs: number } {
  const nowMs = params.nowMs ?? Date.now();
  pruneBuckets(nowMs);
  const cutoff = nowMs - params.windowMs;
  let entry = buckets.get(params.bucketKey);
  if (!entry) {
    entry = { timestamps: [] };
    buckets.set(params.bucketKey, entry);
  }
  entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

  if (entry.timestamps.length >= params.limit) {
    const resetInMs = Math.max(1000, entry.timestamps[0] + params.windowMs - nowMs);
    if (params.logOnBlock) {
      try {
        const db = getDb();
        const detail = `تجاوز حد الحماية (${params.scope}): ${entry.timestamps.length}/${params.limit} خلال ${Math.round(params.windowMs / 1000)} ثانية`;
        db.prepare(
          `INSERT INTO rate_limit_events (user_id, bucket, scope, detail, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(params.userId ?? null, params.bucketKey, params.scope, detail, nowMs);
        writeSystemLog('warn', 'anti-abuse', detail, {
          userId: params.userId ?? null,
          scope: params.scope,
        });
      } catch {
        // ignore logging failure
      }
    }
    return {
      allowed: false,
      count: entry.timestamps.length,
      remaining: 0,
      resetInMs,
    };
  }

  entry.timestamps.push(nowMs);
  return {
    allowed: true,
    count: entry.timestamps.length,
    remaining: Math.max(0, params.limit - entry.timestamps.length),
    resetInMs: 0,
  };
}

export function clearRateLimitBucketsForTest(): void {
  buckets.clear();
}
