import { sql } from "drizzle-orm";
import { asServer } from "@/lib/db/client";
import { SWEEP_PATH, worker } from "@/lib/qstash";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Every ten minutes: starts races, notices stations that closed without a runner, and ends races past their last cut-off. */
export const POST = worker(SWEEP_PATH, async () => {
  const [row] = await asServer((tx) => tx.execute<{ started: number; missed: number; completed: number }>(sql`select * from trailguard_private.sweep()`));
  return { ...row };
});
