import "server-only";
import { log } from "./log";
import { redis } from "./redis";

const memory = new Map<string, { value: unknown; until: number }>();

/**
 * Remembers a value for `ttlSeconds`, shared through Redis when it is configured and per server otherwise. A failing
 * `load` gives null and is remembered for a minute, so a service that is down is not asked again by every request.
 */
export async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T | null> {
  const known = memory.get(key);
  if (known && known.until > Date.now()) return known.value as T | null;
  const remember = (value: T | null, seconds: number) => {
    if (memory.size > 500) memory.clear();
    memory.set(key, { value, until: Date.now() + seconds * 1000 });
    return value;
  };
  const store = redis();
  const stored = await store?.get<string>(key).catch(() => null);
  // This server may be holding a copy that is nearly as old as the stored one, so it keeps it only briefly.
  if (stored) return remember(JSON.parse(stored) as T, 60);
  try {
    const value = await load();
    await store?.set(key, JSON.stringify(value), { ex: ttlSeconds }).catch(() => undefined);
    return remember(value, store ? 60 : ttlSeconds);
  } catch (error) {
    log("warn", "cache.load_failed", { key, error });
    return remember(null, 60);
  }
}
export const forgetCached = () => memory.clear();
