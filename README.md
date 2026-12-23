# TrailGuard Command

Race control for mountain ultras. TrailGuard matches GPS positions to the course in PostGIS, so it knows how far along the trail each runner is, and projects who will reach the next aid station before it closes.

**Live:** https://trailguard-command.vercel.app. Press "Open the live demo", no account needed.

The demo is a 100 km race on Mount Rinjani, Lombok, seven hours after the start: real trail geometry, 6 aid stations with cut-offs, 3 rescue units and 25 invented runners.

**Try this:** one runner, Dewi Anjarsari, has been in a dead zone for 28 minutes. Under "Bring Dewi back", open her beacon (a phone is best) and start the practice walk. Her first signal arrives in race control, and the missing kilometres are filled in along the trail with a confidence. Then switch on "No signal" or "85 m off the trail", or send an SOS.

**Then the 3D command center:** press "Start live race simulation (25 runners)". In four minutes a runner disappears into a dead zone and comes back, another loses the trail in fog, and a third sends an SOS from the summit ridge. The page takes you to each of them. Send the unit that gets there first and watch it walk.

**And what families see:** https://trailguard-command.vercel.app/live/rinjani-skyultra-100k. No login, and nothing on it that a family should not learn from a web page.

**Status:** all four phases are done.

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

## What happens to a GPS packet

```mermaid
flowchart TD
  phone["Beacon page<br/>stores every position in IndexedDB first"] -->|"batches, SOS first and alone"| api["POST /api/v1/telemetry/ingest<br/>key, rate limit, Zod per packet"]
  tracker["Other trackers, through a gateway key"] --> api
  api --> lock["Transaction per runner,<br/>their row locked"]
  lock --> match["match_track()<br/>whole batch against the course"]
  match --> gap{"More than 180 s<br/>since the last point?"}
  gap -->|yes| atgi["Reconstruct the way,<br/>is_interpolated = true"]
  gap -->|no| judge
  atgi --> judge["Check-ins, pace, cut-off,<br/>off course, cold, not moving"]
  weather["Open-Meteo<br/>cached 15 minutes"] --> judge
  judge --> alerts["Alerts raised, updated or closed"]
  alerts -->|"answer only now"| phone
  qstash["QStash, every 10 minutes"] --> sweep["Sweep: runners who send nothing"] --> alerts
```

The answer goes out after everything is stored, and only then does the phone delete its copy. If the answer is lost, the batch is sent again and recognised by runner and time.

```bash
curl -X POST https://trailguard-command.vercel.app/api/v1/telemetry/ingest \
  -H "Authorization: Bearer tg_gateway_..." -H "Content-Type: application/json" \
  -d '{"packets":[{"bib_number":"101","lat":-8.3919,"lng":116.4194,"elevation_m":2013,"heart_rate":148,"battery_pct":71,"recorded_at":"2027-05-01T04:12:00Z"}]}'
```

Up to 500 packets a request. A bad packet is listed under `rejected` and does not hold back the others. `lat` and `lng` may be missing only when `is_sos` is true. Beacons get 60 requests a minute, gateways 300, and an SOS is never limited.

## Rules that raise an alert

| Alert | When | Closes |
|---|---|---|
| Off course | More than 50 m from the trail | By itself at 40 m or less |
| Not moving | Within 75 m for over 15 minutes, away from any aid station. 75 m in 15 minutes is the spec's 0.3 km/h, without mistaking GPS noise for walking | By itself after moving on |
| Hypothermia risk | Above 2,500 m, under 6 °C, and either not moving as above or over 45 % slower than their usual pace. Score from 0 to 100 from wind chill, rain, height and time; critical from 60 | Only by a person |
| Likely to miss a cut-off | The projection ends after the station closes | By itself when back on schedule |
| SOS | The runner tapped it | Only by a person |

An alert that a rescue unit was sent to never closes by itself. After a person closes one, the same alert stays quiet for 30 minutes, except an SOS. A race official should treat all of these as a prompt to look, not as a diagnosis.

## The command center

`/dashboard/command/<race>` is a relief map in 3D, an elevation profile, and the alerts that need an answer.

- **The map** is drawn in the browser with MapLibre from open data, without a key: heights from the Terrarium tiles on AWS, contours computed from them, water, paths and names from OpenFreeMap. The course is coloured by steepness. If the names or the water do not load, the course and everyone on it still do. Without WebGL the rest of the page works.
- **The profile** and the map point at the same place: move along one and a ring moves on the other.
- **The medical card** is read by its own query, one runner at a time, and only when someone opens it. It opens by itself for an SOS or a hypothermia risk.

- **Each runner has a way ahead.** Pick one, and the map draws the trail to their next station with the clock times they are expected along it. The panel lists every station to the finish. All of it comes from their own measured pace, the slopes still to come, and how long they usually stop.
- **While someone is out of contact**, the map marks where they most likely are by now, and the stretch between a quarter slower and a quarter faster. It is a guess and is drawn as one.
- **Pointing at a runner** shows their height, pace, heart rate, battery and next arrival. Pressing a station shows who came through and its weather.

### Who gets there first

Distance on the map is a poor guide on a mountain, and distance along the course is one too: on an out-and-back course a sweeper at km 16.8 stands 400 m from a runner at km 19.7. So the course is treated as a network of trails. Wherever two passes run within 15 m of each other, side by side and in height, they are joined. Dijkstra finds the quickest way in walking time, either direction, with Tobler's slope on every piece, so up and down cost what they cost.

Flat-ground speeds are 6.5 km/h for medics, 5.5 for sweepers and 4.5 for an evacuation team, and 1.5 km/h off the trail. They are assumptions, chosen to be cautious. The two units that arrive first are offered. The time is worked out again on the server when one is sent.

A unit can be on its way to one alert only: a unique index decides, not the page, when two people press at the same moment. A trigger sets a unit free when its alert is closed, the unit is called back, or the runner is deleted, whichever code does it.

## The simulated race

```mermaid
sequenceDiagram
  participant A as Command center, any visitor
  participant S as POST .../simulation
  participant I as ingest()
  participant DB as PostgreSQL
  loop every 3 seconds, while someone looks
    A->>S: advance
    S->>DB: lock the race row, or leave if someone has it
    S->>S: signals at the new race time, a pure function
    S->>I: about 24 packets, in four lanes
    I->>DB: match, reconstruct, judge, save
    S->>DB: move the rescue units, store the clock
    A->>DB: read the race
  end
```

- **Nothing is played back.** The simulator only makes up what beacons send. That a gap is reconstructed, an alert raised or a cut-off missed is worked out by the same code that handles real signals. It found a real bug that way: a rest at a station counted as lying on the trail when the way out led back past the way in.
- **There is no process to keep alive.** Vercel stops a function when it has answered. So the race moves when an open page asks, by as much time as has passed. If ten people watch, one of them moves it and the others leave empty-handed at the row lock. If nobody watches, it waits.
- **It is the same every time.** A runner's position depends only on the race time and one seed, not on how often anyone asked. The weather is part of the story too.
- **It runs in the recent past**, 75 race minutes at 20 times real speed, so that no signal lies in the future. A race has its own clock while it is simulated, and arrival times follow it.
- **Only example races can be simulated**, and a real beacon is turned away from one that is. The database refuses a simulated clock on any other race.

## The public page

`/live/<race>` shows the map, the leaderboard overall and for women and men, a search, each runner's station times, and the latest check-ins. `?bib=100K-007` opens one runner. A race is private until its organizer opens it under Race setup.

It is served by a database role of its own, `trailguard_public`. That role can read five views and no table, so a careless query fails instead of leaking. The views have no medical column, no contact and no position, only the distance along the course. An SOS, a cold risk, being off course and not moving all read "Racing": a family should hear that from a person.

The CDN keeps an answer for five seconds, so a thousand visitors cost the database one query.

## The maths

- Reconstruction (ATGI): both ends of the gap are matched to the course. The time in between is shared out by effort, `Σ length / factor(slope)`, so the runner is slower uphill. A point a minute, at most 120.
- Confidence: `min(v_gap / v_usual, v_usual / v_gap) · e^(−t / 4 h)`, where `v` is flat-ground speed. When a phone later delivers what it recorded in the gap, the recording replaces the guess.
- Expected arrivals: the same sum from the last signal, plus the runner's median stop at each station on the way, or ten minutes before their first.
- Likely place in a dead zone: the distance covered since the last signal at 0.75, 1 and 1.25 times the usual speed. The 25 % is an assumption, not a measured spread.
- Matching: of all places on the course within reach, the one with the lowest `offset + 0.05 · |distance − expected|` wins, with twice the weight for going backwards.

- Speed on a slope (Tobler): `W = 6 · exp(−3.5 · |dh/dx + 0.05|)` km/h
- Slope factor: `W(slope) / W(0)`. Grade-adjusted pace is `60 · factor / speed`.
- Cut-off projection: the sum over every 100 m still to go of `length / (flat speed · factor · freshness)`, where freshness falls 1.2 % an hour to a floor of 70 %.

## The beacon

`/beacon/<bib>#<key>` needs no app and no login. A service worker keeps the page on the phone, so it opens without signal. The key sits after the `#`, which browsers never send with an address, and only its SHA-256 hash is in the database. A new link ends the old one.

Limits worth knowing: a browser gives no positions while the phone is locked, so the page keeps the screen on, which costs battery. For a real race, use dedicated trackers through a gateway key and the beacon as a second line. An SOS needs a signal like everything else.

## Access rules

The server never uses a service role key. It connects as `trailguard_app` and runs every query for a signed-in person as `trailguard_member`, whose rows are filtered by row-level security to the races they organize. That includes the spatial functions. Supabase's `anon` and `authenticated` roles have no grants at all, and the overview query does not select medical columns.

## Run it locally

Node 22 and PostgreSQL 15 or newer with PostGIS 3.3 or newer.

```bash
npm install
npm test        # needs redis-server; rebuilds the database "trailguard_test" from supabase/migrations
npm run dev     # needs .env.local, see .env.example
```

GitHub Actions runs the type check, the linter, all tests against PostGIS and Redis, and the build on every push.

Tests connect to `postgres://postgres:postgres@localhost:5432/trailguard_test`. Set `TEST_DATABASE_URL` to use another server; its database name must contain "test".

For a Supabase project: run the files in `supabase/migrations` in order, set a password for the role `trailguard_app`, create the demo login with `supabase/demo.sql`, and fill in `.env.local`. The pooler's host differs per project (`aws-0-…` or `aws-1-…`): copy it from **Connect** in the Supabase dashboard. `/api/health` says whether the app reaches its database.

| Variable | |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Sign-in only. The browser never queries the database. |
| `DATABASE_URL` | The `trailguard_app` role through the transaction pooler |
| `DEMO_PASSWORD` | Password of `demo@trailguard.dev`, used on the server by the demo button |
| `APP_URL` | Optional public address |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Optional. Rate limits and the weather cache. Without them PostgreSQL counts, and each server keeps its own weather |
| `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Optional. The ten-minute sweep for runners who send nothing. The app creates the schedule itself, which also needs Redis |
| `NEXT_PUBLIC_GOOGLE_LOGIN` | `true` once Google sign-in is configured |

## Different from the spec

- **Slicing uses `ST_LocateBetween`, not `ST_LineSubstring`.** Substring takes fractions of the flat length. The measured line can be cut at exact metres, which is what reconstruction needs.
- **`race_routes.measured_geom`** is an extra column: the course in UTM metres with the distance in M.
- **`aid_stations.kind` and `gear_note`** are extra: the finish has a cut-off too, and the spec asks for gear notes without giving them a column. `checkpoint_logs` and `telemetry_points` carry `event_id` in their foreign keys, so a point cannot be filed under another race's runner.
- **No service role key**, for the reason above.
- **The runner's row in PostgreSQL is the live state**, not `runner:{id}:state` in Redis. Every packet has to lock and read that row anyway, and a second copy could disagree with it.
- **Packets are processed before the answer**, not buffered in Redis. The phone deletes its copy on that answer, so the answer has to mean "stored and judged".
- **Ingestion needs a key.** The spec names none, but without one anybody could move a runner.
- **"Not moving" is a distance, not a speed.** GPS noise alone looks like 1 km/h.
- **The base map is our own style, not OpenTopoMap.** OpenTopoMap is run by volunteers who ask apps not to lean on it, and a printed map draped over terrain blurs. Tilezen heights and OpenFreeMap are meant for this.
- **The command center asks every five seconds** (three while a race is simulated) instead of using Supabase Realtime. Realtime would need the browser to read the tables, and the browser has no rights to any. A race of 25 is about 3 kB a time.
- **The simulator's signals enter through `ingest()`, not through the HTTP endpoint.** The key check and rate limit would be the only difference.
- **Rescue routes follow the course only.** Other paths are drawn on the map but not known to be passable.
- **The practice walk exists only in the example race**, so a real race never holds invented positions.
- **The summit ridge is 3,640 m, not 3,726 m.** The course turns where the mapped trail data does, a little short of the peak.

## Data

Trail geometry © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL, routed with Valhalla and simplified to 3 m. Elevation from SRTM, sampled every 150 m. Map: heights from [Tilezen](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) on AWS, everything else from [OpenFreeMap](https://openfreemap.org) and OpenStreetMap. Weather by [Open-Meteo](https://open-meteo.com/), CC BY 4.0. The course is a demonstration, not an official race and not a guide for hiking. The runners, their medical details and their contacts are invented; the phone numbers come from the range Ofcom reserves for fiction.
