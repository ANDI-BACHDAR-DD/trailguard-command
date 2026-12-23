import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import course from "../../data/rinjani-100k.json";
import { asServer } from "@/lib/db/client";
import { events, raceRoutes } from "@/lib/db/schema";
import { lineStringZ, type LngLatEle } from "@/lib/geo/sql";

export const RINJANI = course as unknown as LngLatEle[];

/** Superuser connection, for what Supabase Auth or a person at the console would do. */
export const admin = postgres(process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/trailguard_test", { max: 4, onnotice: () => {} });

/** A new auth user, then what the app does on their first visit. */
export async function signUp(name = "Test User") {
  const id = randomUUID();
  const email = `${id}@example.com`;
  await admin`insert into auth.users (id, email) values (${id}, ${email})`;
  await asServer((tx) => tx.execute(sql`select trailguard_private.ensure_profile(${id}, ${email}, ${name})`));
  return { id, email };
}

/** An event with a course compiled from the given points. */
export async function createRace(organizerId: string, points: readonly LngLatEle[] = RINJANI) {
  const id = randomUUID();
  return asServer(async (tx) => {
    await tx.insert(events).values({ id, organizerId, title: "Test race", slug: `test-${id}`, location: "Test", startTime: new Date() });
    await tx.execute(sql`insert into trailguard.race_routes (event_id, name, route_geom) values (${id}, 'Test course', ${lineStringZ(points)})`);
    const [route] = await tx.select().from(raceRoutes).where(eq(raceRoutes.eventId, id));
    return { id, route: route! };
  });
}

/** The PostgreSQL error code a promise fails with, whether or not Drizzle wrapped the original error. */
export async function failsWith(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
  return undefined;
}
