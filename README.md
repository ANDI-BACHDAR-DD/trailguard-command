# TrailGuard Command

Race control for mountain ultras. TrailGuard matches GPS positions to the course in PostGIS, so it knows how far along the trail each runner is, and projects who will reach the next aid station before it closes.

**Live:** https://trailguard-command.vercel.app. Press "Open the live demo", no account needed.

The demo is a 100 km race on Mount Rinjani, Lombok, seven hours after the start: real trail geometry, 6 aid stations with cut-offs, 3 rescue units and 25 invented runners.

**Status:** phase 1 of 4. Done: course compiler, spatial functions, access rules, demo race, race overview. Next: GPS ingestion with dead-zone reconstruction, then the 3D map with rescue dispatch, then the live simulator and the public page.

## How a position becomes a distance

```mermaid
flowchart LR
  gpx["Course points<br/>lng, lat, elevation"] -->|insert| route["route_geom<br/>LineStringZ, EPSG:4326"]
  route -->|"compile_route() trigger"| measured["measured_geom<br/>LineStringZM in metres<br/>M = 3D distance from the start"]
  route -->|"compile_route() trigger"| profile["Elevation profile<br/>every 100 m, with grade"]
  gps["GPS position"] --> locate["locate_on_route()"]
  last["Last known distance"] -->|window| locate
  measured --> locate
  locate --> out["km 82.1, 3 m off the trail,<br/>2,013 m high, on course"]
  gps --> station["station_at()<br/>100 m geofence"]
  profile --> cutoff["Cut-off projection<br/>Tobler, 100 m at a time"]
```

| Function | Answers | PostGIS |
|---|---|---|
| `locate_on_route(route, lng, lat, from, to)` | How far along is this position, and is it within 50 m of the trail? | `ST_LocateBetween`, `ST_LineLocatePoint`, `ST_DWithin(geography)` |
| `point_at(route, metres)` | Where is km 31.4? | `ST_LocateAlong` |
| `route_slice(route, from, to)` | What does the trail between two distances look like? | `ST_LocateBetween` |
| `station_at(event, lng, lat, near)` | Which aid station is this, and on which visit? | `ST_DWithin(geography)` |

**Why the window matters.** The course is out and back, so the lake camp is both km 26.1 and km 82.1. The nearest point on the line cannot tell them apart. Cutting the line to the stretch a runner can have reached since their last signal does. Try it under "Check a GPS position" in the demo.

**Why M and not a fraction.** `ST_LineLocatePoint` returns a fraction of the line's flat length. On a course with 6,115 m of climbing that is not the distance run. Storing the 3D distance in every vertex makes it a lookup.

## The maths

- Speed on a slope (Tobler): `W = 6 · exp(−3.5 · |dh/dx + 0.05|)` km/h
- Slope factor: `W(slope) / W(0)`. Grade-adjusted pace is `60 · factor / speed`.
- Cut-off projection: the sum over every 100 m still to go of `length / (flat speed · factor · freshness)`, where freshness falls 1.2 % an hour to a floor of 70 %.

## Access rules

The server never uses a service role key. It connects as `trailguard_app` and runs every query for a signed-in person as `trailguard_member`, whose rows are filtered by row-level security to the races they organize. That includes the spatial functions. Supabase's `anon` and `authenticated` roles have no grants at all, and the overview query does not select medical columns.

## Run it locally

Node 22 and PostgreSQL 15 or newer with PostGIS 3.3 or newer.

```bash
npm install
npm test        # rebuilds the database "trailguard_test" from supabase/migrations
npm run dev     # needs .env.local, see .env.example
```

Tests connect to `postgres://postgres:postgres@localhost:5432/trailguard_test`. Set `TEST_DATABASE_URL` to use another server; its database name must contain "test".

For a Supabase project: run the files in `supabase/migrations` in order, set a password for the role `trailguard_app`, create the demo login with `supabase/demo.sql`, and fill in `.env.local`. The pooler's host differs per project (`aws-0-…` or `aws-1-…`): copy it from **Connect** in the Supabase dashboard. `/api/health` says whether the app reaches its database.

| Variable | |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Sign-in only. The browser never queries the database. |
| `DATABASE_URL` | The `trailguard_app` role through the transaction pooler |
| `DEMO_PASSWORD` | Password of `demo@trailguard.dev`, used on the server by the demo button |
| `APP_URL` | Optional public address |
| `NEXT_PUBLIC_GOOGLE_LOGIN` | `true` once Google sign-in is configured |

## Different from the spec

- **Slicing uses `ST_LocateBetween`, not `ST_LineSubstring`.** Substring takes fractions of the flat length. The measured line can be cut at exact metres, which is what reconstruction needs.
- **`race_routes.measured_geom`** is an extra column: the course in UTM metres with the distance in M.
- **`aid_stations.kind` and `gear_note`** are extra: the finish has a cut-off too, and the spec asks for gear notes without giving them a column. `checkpoint_logs` and `telemetry_points` carry `event_id` in their foreign keys, so a point cannot be filed under another race's runner.
- **No service role key**, for the reason above.
- **The summit ridge is 3,640 m, not 3,726 m.** The course turns where the mapped trail data does, a little short of the peak.

## Data

Trail geometry © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL, routed with Valhalla and simplified to 3 m. Elevation from SRTM, sampled every 150 m. The course is a demonstration, not an official race and not a guide for hiking. The runners, their medical details and their contacts are invented; the phone numbers come from the range Ofcom reserves for fiction.
