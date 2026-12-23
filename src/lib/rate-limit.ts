import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { asServer } from "./db/client";
import { AppError, tooMany } from "./errors";
import { log } from "./log";
import { redis } from "./redis";

/** Vercel sets x-forwarded-for itself, so a client cannot spoof the first entry there. */
export function clientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** Fixed window, counted in one atomic upsert. Keys are hashed so no IP address is stored. */
export async function rateLimit(scope: string, identity: string, limit: number, windowSeconds: number) {
  const key = createHash("sha256").update(`${scope}:${identity}`).digest("base64url");
  const rows = await asServer((tx) => tx.execute<{ ok: boolean }>(sql`select trailguard_private.hit_rate_limit(${key}, ${limit}, ${windowSeconds}) as ok`));
  if (!rows[0]?.ok) throw tooMany("RATE_LIMITED", "Too many requests. Wait a moment and try again.", windowSeconds * 1000);
}

/**
 * Sliding window: remembers when each accepted request came, so a burst across a minute boundary gets no double share.
 * Answers 0 when the request may go ahead, or how many milliseconds until the oldest one leaves the window. The clock is
 * Redis's own, so servers cannot disagree about it.
 */
const SLIDING_WINDOW = `
local now = redis.call('TIME'); now = now[1] * 1000 + math.floor(now[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ARGV[2])
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 0
end
return math.max(1, redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2] + ARGV[2] - now)`;

/** For devices that send all day. Falls back to PostgreSQL's fixed window when Redis is missing or down. */
export async function slidingLimit(scope: string, identity: string, limit: number, windowSeconds: number) {
  const store = redis();
  if (store) {
    try {
      const wait = Number(await store.eval(SLIDING_WINDOW, [`trailguard:limit:${scope}:${identity}`], [String(limit), String(windowSeconds * 1000), randomUUID()]));
      if (wait > 0) throw tooMany("RATE_LIMITED", "Too many requests. Send positions in batches.", wait);
      return;
    } catch (error) {
      if (error instanceof AppError) throw error;
      log("warn", "rate_limit.redis_failed", { error });
    }
  }
  await rateLimit(scope, identity, limit, windowSeconds);
}
