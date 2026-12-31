import { getDatabase } from '../config/db';

/**
 * Fixed-window rate limiter backed by MongoDB.
 *
 * MongoDB is shared across all serverless instances, so this provides
 * distributed rate limiting without requiring Redis or an external provider.
 * Stale windows are reclaimed automatically by a TTL index on `expiresAt`.
 *
 * Returns { allowed, remaining, reset }. Callers should respond 429 when
 * `allowed` is false, ideally with a `Retry-After` header derived from `reset`.
 */
export async function checkRateLimit(
  key: string,
  options: { limit: number; windowMs: number }
): Promise<{ allowed: boolean; remaining: number; reset: number }> {
  const { limit, windowMs } = options;
  const db = await getDatabase();
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const expiresAt = new Date(windowStart + windowMs);

  const doc = await db.collection('rateLimits').findOne({ key, windowStart });

  if (!doc) {
    await db.collection('rateLimits').insertOne({
      key,
      windowStart,
      count: 1,
      expiresAt,
    });
    return { allowed: true, remaining: Math.max(limit - 1, 0), reset: windowStart + windowMs };
  }

  if (doc.count >= limit) {
    return { allowed: false, remaining: 0, reset: doc.expiresAt.getTime() };
  }

  await db.collection('rateLimits').updateOne({ _id: doc._id }, { $inc: { count: 1 } });
  return { allowed: true, remaining: Math.max(limit - doc.count - 1, 0), reset: windowStart + windowMs };
}
