import { eq } from "drizzle-orm";
import { asServer } from "@/lib/db/client";
import { runners } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { route } from "@/lib/http";
import { slidingLimit } from "@/lib/rate-limit";
import { loadContext } from "@/lib/telemetry/context";
import { authenticateSender } from "@/lib/telemetry/keys";

export const dynamic = "force-dynamic";

/** What the beacon page shows before it has sent anything: whose beacon this is and which race it reports to. */
export const GET = route("beacon.session", async (request) => {
  const sender = await authenticateSender(request.headers.get("authorization"));
  if (!sender.runner) throw new AppError(403, "NOT_A_BEACON", "This is a gateway key. A beacon needs the link made for one runner.");
  await slidingLimit("session", sender.keyId, 30, 60);
  const race = await loadContext(sender.eventId, Date.now());
  const [runner] = await asServer((tx) => tx.select({ name: runners.fullName, distance: runners.distanceAlongRouteM, seen: runners.lastSeenAt, flatKmh: runners.flatKmh }).from(runners).where(eq(runners.id, sender.runner!.id)));
  return Response.json({
    ok: true,
    data: {
      runner: { bib: sender.runner.bib, name: runner!.name, distance_m: runner!.distance, last_seen_at: runner!.seen },
      race: { title: race.title, time_zone: race.timeZone, starts_at: new Date(race.start), status: race.status },
      // Only the example race can be walked without being there, so a real race never holds invented positions.
      practice: race.isDemo ? { flat_kmh: runner!.flatKmh ?? 7, course: race.profile.map((p) => [p.dist_m, p.lat, p.lng, p.ele_m, p.grade_pct]) } : null,
    },
  }, { headers: { "Cache-Control": "no-store" } });
});
