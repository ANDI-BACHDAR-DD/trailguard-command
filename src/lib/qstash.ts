import "server-only";
import { Client, Receiver } from "@upstash/qstash";
import { appUrl, env } from "./env";
import { log } from "./log";
import { redis } from "./redis";

export const SWEEP_PATH = "/api/workers/sweep";

/** Raise the version after changing a schedule, so running deployments pick it up. */
const SCHEDULES_KEY = "trailguard:schedules:v1";
const SCHEDULES = [
  // Signals are judged as they arrive. This covers the runners who send none, at 144 of QStash's 1,000 free messages a day.
  { scheduleId: "trailguard-sweep", path: SWEEP_PATH, cron: "*/10 * * * *" },
] as const;

function client(): Client | null {
  const { QSTASH_TOKEN: token, QSTASH_URL: baseUrl } = env();
  return token ? new Client({ token, ...(baseUrl && { baseUrl }) }) : null;
}

/**
 * Creates the recurring job, or updates it: a schedule with a known id is replaced, never duplicated. Runs after
 * a dashboard page has been sent, and Redis remembers for a day that it was done, so it costs almost nothing.
 */
export async function ensureSchedules(): Promise<"done" | "known" | "off" | "failed"> {
  const [qstash, store] = [client(), redis()];
  // Preview deployments and local servers must not take over production's jobs.
  if (!qstash || !store || (process.env.VERCEL && process.env.VERCEL_ENV !== "production")) return "off";
  try {
    if (!(await store.set(SCHEDULES_KEY, "1", { nx: true, ex: 86_400 }))) return "known";
    for (const { scheduleId, path, cron } of SCHEDULES) await qstash.schedules.create({ scheduleId, cron, destination: appUrl(path), body: "{}", headers: { "Content-Type": "application/json" }, retries: 2 });
    log("info", "qstash.schedules_set");
    return "done";
  } catch (error) {
    log("error", "qstash.schedules_failed", { error });
    await store.del(SCHEDULES_KEY).catch(() => undefined);
    return "failed";
  }
}

/** Only QStash, signing with our keys, may call a worker. */
export async function verifyQStash(signature: string | null, body: string, path: string): Promise<boolean> {
  const { QSTASH_CURRENT_SIGNING_KEY: currentSigningKey, QSTASH_NEXT_SIGNING_KEY: nextSigningKey } = env();
  if (!signature || !currentSigningKey || !nextSigningKey) return false;
  try {
    return await new Receiver({ currentSigningKey, nextSigningKey }).verify({ signature, body, url: appUrl(path) });
  } catch {
    return false;
  }
}

/** Wraps a job that only QStash may start. A failure answers 500, so QStash tries again. */
export const worker = (path: string, job: () => Promise<Record<string, unknown>>) => async (request: Request): Promise<Response> => {
  const body = await request.text();
  if (!(await verifyQStash(request.headers.get("upstash-signature"), body, path))) return Response.json({ ok: false }, { status: 401 });
  try {
    const result = await job();
    log("info", "worker.done", { path, ...result });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    log("error", "worker.failed", { path, error });
    return Response.json({ ok: false }, { status: 500 });
  }
};
