import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import { asServer, asUser } from "@/lib/db/client";
import { aidStations, checkpointLogs, events, incidents, raceRoutes, runners, sarUnits, telemetryPoints } from "@/lib/db/schema";
import { seedExample } from "@/lib/demo/seed";
import { locateOnRoute } from "@/lib/geo/sql";
import { admin, createRace, failsWith, signUp } from "./support/fixtures";

const TABLES = { events, raceRoutes, aidStations, runners, telemetryPoints, checkpointLogs, sarUnits, incidents };
let director: string;
let stranger: string;

beforeAll(async () => {
  director = (await signUp("Director")).id;
  stranger = (await signUp("Stranger")).id;
  await seedExample({ ownerId: director });
});

describe("row-level security", () => {
  test.each(Object.entries(TABLES))("%s: the organizer sees their rows, a stranger sees none", async (_, table) => {
    expect((await asUser(director, (tx) => tx.select({ one: sql`1` }).from(table))).length).toBeGreaterThan(0);
    expect(await asUser(stranger, (tx) => tx.select({ one: sql`1` }).from(table))).toEqual([]);
  });
  test("the spatial functions do not measure against someone else's course", async () => {
    const { route } = await createRace(director);
    const at = { lat: -8.3919, lng: 116.41938 };
    expect(await asUser(director, (tx) => locateOnRoute(tx, route.id, at))).not.toBeNull();
    expect(await asUser(stranger, (tx) => locateOnRoute(tx, route.id, at))).toBeNull();
  });
  test("no user in the session means no rows", async () => {
    const rows = await asServer(async (tx) => {
      await tx.execute(sql`set local role trailguard_member`);
      return tx.select().from(runners);
    });
    expect(rows).toEqual([]);
  });
  test("organizers cannot write race data directly, or rename someone else", async () => {
    expect(await failsWith(asUser(director, (tx) => tx.update(runners).set({ distanceAlongRouteM: 1 })))).toBe("42501");
    expect(await failsWith(asUser(director, (tx) => tx.delete(incidents)))).toBe("42501");
    await asUser(stranger, (tx) => tx.execute(sql`update trailguard.profiles set full_name = 'Mine'`));
    const [row] = await admin<{ name: string }[]>`select full_name as name from trailguard.profiles where id = ${director}`;
    expect(row!.name).toBe("Director");
  });
  test("Supabase's browser roles have no way in", async () => {
    for (const role of ["anon", "authenticated"]) {
      expect(await failsWith(admin.begin((tx) => tx.unsafe(`set local role ${role}; select * from trailguard.runners`)))).toBe("42501");
    }
  });
  test("every table has row-level security on", async () => {
    const open = await admin`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname like 'trailguard%' and c.relkind = 'r' and not c.relrowsecurity`;
    expect(open).toEqual([]);
  });
  test("every geometry column has a GIST index", async () => {
    const missing = await admin`
      select a.attrelid::regclass::text as table, a.attname from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'trailguard' and c.relkind = 'r' and a.atttypid = 'extensions.geometry'::regtype
        and not exists (select from pg_index i join pg_class ic on ic.oid = i.indexrelid join pg_am m on m.oid = ic.relam where i.indrelid = c.oid and m.amname = 'gist' and a.attnum = any (i.indkey))`;
    expect(missing).toEqual([]);
  });
});

describe("integrity", () => {
  const ids = async (owner: string) => {
    const [row] = await admin<{ event: string; runner: string; unit: string }[]>`
      select e.id as event, (select id from trailguard.runners where event_id = e.id limit 1) as runner, (select id from trailguard.sar_units where event_id = e.id limit 1) as unit from trailguard.events e where e.organizer_id = ${owner} and e.status = 'LIVE' limit 1`;
    return row!;
  };
  test("a GPS point cannot be filed under another race's runner", async () => {
    const mine = await ids(director);
    const other = await createRace(stranger);
    expect(await failsWith(admin`insert into trailguard.telemetry_points (runner_id, event_id, point_geom, recorded_at) values (${mine.runner}, ${other.id}, extensions.st_geomfromtext('POINT Z(116 -8 0)', 4326), now())`)).toBe("23503");
  });
  test("one open alert of a kind per runner; a new one is allowed after it is resolved", async () => {
    const { event, runner } = await ids(director);
    const raise = () => admin`insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom) values (${event}, ${runner}, 'OFF_COURSE', 'HIGH', '85 m', extensions.st_geomfromtext('POINT Z(116 -8 0)', 4326))`;
    await raise();
    expect(await failsWith(raise())).toBe("23505");
    await admin`update trailguard.incidents set status = 'RESOLVED', resolved_at = now() where runner_id = ${runner} and type = 'OFF_COURSE'`;
    await raise();
  });
  test("an event can be deleted while a unit is dispatched to one of its incidents", async () => {
    const owner = (await signUp()).id;
    await seedExample({ ownerId: owner });
    const { event, unit } = await ids(owner);
    await admin`update trailguard.incidents set status = 'DISPATCHED', dispatched_at = now(), arrival_eta = now(), assigned_sar_id = ${unit}, resolved_at = null where id = (select id from trailguard.incidents where event_id = ${event} limit 1)`;
    expect(await failsWith(admin`delete from trailguard.sar_units where id = ${unit}`)).toBe("23503");
    await admin`delete from trailguard.events where id = ${event}`;
    const [left] = await admin<{ n: number }[]>`select count(*)::int as n from trailguard.incidents where event_id = ${event}`;
    expect(left!.n).toBe(0);
  });
  test("the shared demo login cannot be changed by a visitor", async () => {
    const id = crypto.randomUUID();
    await admin`insert into auth.users (id, email, raw_app_meta_data) values (${id}, ${`${id}@example.com`}, '{"demo": true, "app": "trailguard"}')`;
    expect(await failsWith(admin`update auth.users set encrypted_password = 'x' where id = ${id}`)).toBe("P0001");
  });
});
