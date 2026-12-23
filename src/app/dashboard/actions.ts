"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { asUser } from "@/lib/db/client";
import { raceRoutes } from "@/lib/db/schema";
import { seedDemo, seedExample } from "@/lib/demo/seed";
import { AppError } from "@/lib/errors";
import { explain } from "@/lib/explain";
import { fieldErrors, type FormState } from "@/lib/form";
import { locateOnRoute, stationAt, type RoutePosition, type StationHit } from "@/lib/geo/sql";
import { rateLimit } from "@/lib/rate-limit";
import { APP_HOME } from "@/lib/safe-next";

/** Puts the Rinjani race into the account of someone who has none. */
export async function loadExample(): Promise<void> {
  const { user } = await requireMember();
  await rateLimit("example", user.id, 10, 3600);
  if (user.isDemo) await seedDemo({ ownerId: user.id, olderThanMinutes: 30 });
  else await seedExample({ ownerId: user.id });
  redirect(APP_HOME);
}

const coordinate = (label: string, limit: number) => z.string().trim().min(1, `Enter the ${label}.`).pipe(z.coerce.number<string>(`Enter the ${label} as a number.`).min(-limit, `Between -${limit} and ${limit}.`).max(limit, `Between -${limit} and ${limit}.`));
const position = z.object({
  event: z.uuid(),
  lat: coordinate("latitude", 90),
  lng: coordinate("longitude", 180),
  km: z.string().trim().transform((v) => v || undefined).pipe(z.union([z.undefined(), z.coerce.number<string>("Enter kilometres as a number.").min(0, "Cannot be negative.").max(1000, "At most 1,000 km.")])),
});

export type PositionState = FormState & { result?: { position: RoutePosition; station: StationHit | null; lastKm: number | null } };

/** How far a runner can get between two signals, in metres. Wide enough for a long dead zone, narrow enough to tell the way out from the way back. */
const REACH_M = 15_000;

/** Runs the spatial functions on one GPS position, as the signed-in user, so only their own courses answer. */
export async function checkPosition(_: PositionState, form: FormData): Promise<PositionState> {
  const { user } = await requireMember();
  const parsed = position.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };
  const { event, lat, lng, km } = parsed.data;
  try {
    await rateLimit("position", user.id, 120, 60);
    return await asUser(user.id, async (tx) => {
      const [route] = await tx.select({ id: raceRoutes.id }).from(raceRoutes).where(eq(raceRoutes.eventId, event));
      if (!route) throw new AppError(404, "NO_ROUTE", "This race has no course any more. Load the page again.");
      const from = km === undefined ? undefined : km * 1000;
      const found = await locateOnRoute(tx, route.id, { lat, lng }, from === undefined ? undefined : { from, to: from + REACH_M });
      if (!found) throw new AppError(400, "OUTSIDE", "The last known distance is past the end of the course.");
      return { result: { position: found, station: await stationAt(tx, event, { lat, lng }, found.distanceM), lastKm: km ?? null } };
    });
  } catch (error) {
    return { error: explain("position.check", error) };
  }
}
