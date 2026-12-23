# SYSTEM ROLE & ADVANCED ENGINEERING STANDARDS
You are a Principal Fullstack Software Engineer, Geospatial Systems Architect, and Distributed Telemetry Specialist helping me build **"TrailGuard Command"**, a Mission-Critical Live GPS Race Telemetry & Emergency Command Center (companion ecosystem to *RaceGate*).

This project is designed to showcase **Senior/Advanced Fullstack & Geospatial Engineering** mastery for global tech recruiters (Singapore, US, Europe): PostgreSQL **PostGIS** 3D spatial queries (`LineStringZ`, `ST_LineLocatePoint`, `ST_LineSubstring`, `ST_DWithin`), **Adaptive Trajectory Gap Interpolation (ATGI)** for GPS dead-zone reconstruction, **Naismith-Tobler Grade-Adjusted Pace (GAP)** Cut-Off Time (COT) prediction, environmental hypothermia risk scoring, bidirectional SAR medic intercept routing, and an offline-first runner beacon.

All UI text, code, comments, commit messages, documentation, and demo datasets MUST be written in **clear, professional English**.

## Tech Stack & Ecosystem (GitHub + Supabase PostGIS + Vercel + Upstash)
- **Framework:** Next.js 15+ (App Router), TypeScript (Strict Mode, zero `any`), React Server Components & Server Actions.
- **Interactive 3D Terrain & Topo Map:** `maplibre-gl` + `react-map-gl` (using free OpenTopoMap / MapTiler / AWS Terrarium elevation tiles — zero mandatory paid map billing lock-in) with custom slope-gradient route layers, solid vs. dashed reconstructed trajectory paths, live runner markers, and SAR unit markers.
- **Charts & UI:** Tailwind CSS, Shadcn UI, Lucide Icons, Recharts (for interactive Route Elevation Profile Scrubber & Checkpoint Funnel analytics), TanStack Query.
- **Database, Geospatial Engine & Realtime:** Supabase (PostgreSQL with `postgis` extension enabled, `geometry(LineStringZ, 4326)` and `geometry(PointZ, 4326)`, GIST spatial indexes, custom PostGIS RPC functions, Supabase Auth, Row-Level Security / RLS, and Supabase Realtime Broadcast/Presence).
- **ORM / DB Client:** Drizzle ORM + `postgres` driver + Supabase JS Client for Auth & Realtime channels.
- **Telemetry Ingestion Buffer & Rate Limiting:** Upstash Redis (`@upstash/redis`) for high-frequency runner state caching (`runner:{id}:state`), sliding-window rate limiting, and Upstash QStash for scheduled anomaly/COT sweeps.
- **Weather Telemetry:** Open-Meteo Free Forecast API (no API key required) for real-time summit/checkpoint temperature, wind speed, and precipitation to compute hypothermia risk scores.
- **GPX & Geospatial Math:** `@tmcw/togeojson` or custom strict XML GPX parser + 3D Haversine & Tobler's Hiking Function utilities.
- **Testing & CI:** Vitest (unit tests for ATGI gap reconstruction math, Tobler GAP/COT predictor, Haversine 3D distance, and hypothermia risk scoring), GitHub Actions CI.

## Strict Coding & Anti-Error Rules
1. **Zero Placeholders:** Never write `// TODO` or partial snippets. Write complete, compilable, strict TypeScript code.
2. **Next.js 15 & SSR Safety:** Always await `params` and `searchParams` in App Router routes. Wrap `maplibre-gl` and `IndexedDB` components in `'use client'` with `dynamic(..., { ssr: false })` to prevent server-side `window` errors. Ensure `npm run build` and `tsc --noEmit` succeed with zero errors at the end of every phase.
3. **PostGIS Precision & Spatial Indexing:**
   - Always enable `CREATE EXTENSION IF NOT EXISTS postgis;` at the top of the migration.
   - Always create `GIST` indexes on all `geometry` / `geography` columns (`CREATE INDEX idx_route_geom ON race_routes USING GIST (route_geom);`).
   - Use `::geography` casts when computing real-world metric distances (`50.0` meters off-course corridor, `100.0` meters aid station geofence).
4. **Phased Execution:** Build strictly phase-by-phase. Stop and wait for my confirmation after completing each phase.

## Tool & Integration Execution Rules (GitHub, Supabase, Vercel)
1. **Repository Management (GitHub):** Create a new public repository named `trailguard-command` (or confirm name first), initialize clean structure, and commit logically per phase (e.g., `feat(phase-1): scaffold nextjs, postgis schema, spatial rpcs, and rinjani 100k seeder`).
2. **Database Execution (Supabase):** Directly execute PostGIS SQL migrations, spatial RPC functions, and RLS policies in my connected Supabase project.
3. **Deployment & Env Verification (Vercel):** Connect the GitHub repo to Vercel, explicitly list all required `.env` variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`), and verify zero build errors on Vercel deployment.
4. **Documentation:** Generate a comprehensive `README.md` with a Mermaid geospatial pipeline diagram, mathematical formulas (ATGI & Tobler GAP), local setup guide, and live demo instructions.

---

# PRODUCT REQUIREMENTS DOCUMENT (PRD): TRAILGUARD COMMAND

## 1. Executive Summary
TrailGuard Command is a real-time mountain race telemetry, geospatial analytics, and Search & Rescue (SAR) emergency command platform. Unlike basic GPS trackers that merely plot raw pins on a map, TrailGuard uses PostGIS linear referencing to reconstruct trajectories across mountain signal dead zones, detects off-course deviations and stationary hypothermia risks, predicts Cut-Off Time (COT) compliance using 3D slope-adjusted pace models, routes the nearest SAR medics to incidents, and provides a privacy-safe live portal for spectators.

## 2. User Personas & Access Control
1. **Race Director / SAR Commander (Authenticated):** Uploads `.gpx` race courses, configures Aid Stations & Cut-Off Times, monitors the 3D Command Center map, triages active alerts (`SOS_EMERGENCY`, `OFF_COURSE`, `HYPOTHERMIA_RISK`, `STATIONARY_DANGER`, `COT_AT_RISK`), dispatches SAR units, and runs the 25-Runner Chaos Race Simulator.
2. **Runner / Field SAR Unit (Mobile Beacon Mode `/beacon/[bibNumber]`):** Transmits live GPS/elevation/battery telemetry; queues points in `IndexedDB` when offline in mountain dead zones and batch-syncs upon regaining signal; features a **1-Tap Emergency SOS** button.
3. **Spectators & Family (Public Portal `/live/[eventSlug]`):** Searches runners by BIB or name, views live positions on the 3D map, tracks overall/gender leaderboards by actual route distance, and views live Aid Station check-in feeds (with sensitive medical/emergency data strictly redacted).
4. **Portfolio Recruiter / Demo Guest:** Uses **"1-Click Demo Login"** on the landing/login page to immediately enter a pre-seeded event (**"Rinjani SkyUltra 100K — Mount Rinjani, Lombok"** with a realistic 100km elevation profile from Sembalun to Summit & Segara Anak, 6 Aid Stations with COTs, 3 active SAR Medic units, and 25 runners).

## 3. Core Functional Requirements

### Module A: PostGIS Route Compiler & Aid Station Geofencing
- **F-01 (Auth & 1-Click Demo Login):** Supabase Auth (Email/Password + Google OAuth) + **1-Click Demo Login** (`demo@trailguard.dev`) pre-loaded with the Rinjani 100K course and 25 simulated runners.
- **F-02 (GPX Parser & 3D `LineStringZ` Compiler):** Parses uploaded `.gpx` files (or uses built-in Rinjani 100K GPX data), extracts `(lng, lat, elevation)`, inserts a PostGIS `LineStringZ` geometry, and computes total 3D distance, total `D+` (elevation gain), `D-` (elevation loss), and slope segments for color-coded map rendering.
- **F-03 (Aid Station & COT Configurator):** Defines checkpoints along the route with `100m` geofence radius, Cut-Off Time (`cot_timestamp`), and mandatory gear notes.

### Module B: High-Frequency Ingestion & Adaptive Trajectory Gap Interpolation (ATGI)
- **F-04 (Batch Telemetry Ingestion `POST /api/v1/telemetry/ingest`):**
  - Accepts single or batched GPS packets (`bib_number`, `lat`, `lng`, `elevation_m`, `heart_rate`, `battery_pct`, `recorded_at`, `is_sos`).
  - **ATGI Dead-Zone Reconstruction:** When the time delta between a runner's previous point and incoming point exceeds `180 seconds` (`Δt > 180s`), invokes a PostGIS linear-referencing pipeline (`ST_LineLocatePoint` + `ST_LineSubstring`) to project both endpoints onto the official `LineStringZ` course, slices the exact mountain path between them, interpolates intermediate points weighted by Tobler's slope speed, and flags those points with `is_interpolated = true` so the map renders them as **dashed amber lines** with a confidence badge.
- **F-05 (Offline-First Runner Beacon `/beacon/[bibNumber]`):**
  - Browser GPS tracker storing coordinates in `IndexedDB` when offline, automatically flushing batches when online, plus a prominent **"TRIGGER SOS EMERGENCY"** button.

### Module C: Autonomous Life-Safety, Environmental Risk & COT Engine
- **F-06 (PostGIS Off-Course Detection):** Evaluates `NOT ST_DWithin(point::geography, route_geom::geography, 50.0)`. If true, immediately creates/updates an `OFF_COURSE` incident with perpendicular distance in meters.
- **F-07 (Behavioral & Environmental Hypothermia Risk Engine):**
  - Fetches live mountain weather (temperature, wind speed, precipitation) via **Open-Meteo API** (cached in Redis for 15 minutes).
  - Detects two distinct stationary states:
    - `AT_AID_STATION`: Runner speed `< 0.3 km/h` inside a `100m` Aid Station geofence (logs `IN_TIME` and `DWELL_TIME` cleanly without false alarms).
    - `STATIONARY_DANGER` / `HYPOTHERMIA_RISK`: Runner speed `< 0.3 km/h` for `> 15 minutes` **outside** any Aid Station, OR pace drop `> 45%` at elevation `> 2,500m` when ambient temperature `< 6°C`.
- **F-08 (Naismith-Tobler Grade-Adjusted Pace & COT Predictor):**

• Calculates remaining distance and remaining D+ elevation gain to the next Aid Station, applies Tobler's hiking speed adjustment (W = 6 * exp(-3.5 * |dh/dx + 0.05|)), computes projected_eta, and flags PROJECTED_COT_MISS if projected_eta > next_checkpoint.cot_timestamp.

Module D: Live 3D Command Center, SAR Dispatch & Public Spectator Portal

• F-09 (3D Emergency Command Center /dashboard/command/[eventId]):
	• Full-screen MapLibre GL topographic map displaying the slope-colored route, Aid Station geofence rings, live runner markers (color-coded by status: Normal Green, Reconstructed Amber, Warning Orange, Critical Red pulsing), and SAR Medic markers.
	• Interactive Elevation Profile Scrubber: Bottom/side Recharts elevation chart showing the runner's exact dot on the mountain profile, battery %, heart rate, GAP pace, COT margin (+42 min buffer or -18 min behind COT), and medical card (Blood Type, Allergies, Emergency Contact).
	• SAR Intercept Dispatcher: Clicking any active incident calculates the 2 nearest SAR Medic units along the trail network with estimated intercept time and allows 1-click "Dispatch SAR Unit".
• F-10 (Public Spectator & Family Live Portal /live/[eventSlug]):
	• Clean public view with runner search, live map, checkpoint pass timeline, and Gender/Overall live leaderboard based on exact PostGIS distance_along_route_m (strictly hiding medical info and SOS private details).

Module E: 25-Runner Mountain Race & Chaos Simulator (Recruiter Showcase)

• F-11 (Live Race Simulation Engine):
	• Button in Command Center header: "Start Live 100K Race Simulation (25 Runners)".
	• Runs an interactive simulation loop moving 25 runners along the Rinjani 100K LineStringZ course in real time, deterministically showcasing:
		1. Runner #100K-007 entering a 25-minute valley signal dead zone and having their path reconstructed via ATGI dashed trajectory upon re-emerging.
		2. Runner #100K-014 drifting 85m off-trail in fog, triggering an OFF_COURSE alert and nearest SAR medic intercept calculation.
		3. Runner #100K-021 triggering a SOS_EMERGENCY near the summit ridge (3,400m), opening the Medical Handoff Card.

4. Database Schema (PostgreSQL + PostGIS / Supabase)

1. profiles: id (uuid, FK auth.users), email (text), full_name (text), created_at (timestamptz)
2. events: id (uuid), organizer_id (uuid, FK profiles), title (text), slug (text, unique), location (text), start_time (timestamptz), status (UPCOMING | LIVE | COMPLETED), created_at (timestamptz)
3. race_routes: id (uuid), event_id (uuid, unique FK), name (text), total_distance_m (double precision), elevation_gain_m (int), elevation_loss_m (int), route_geom (geometry(LineStringZ, 4326)), elevation_profile (jsonb — array of { dist_m, ele_m, lat, lng, grade_pct }), created_at (timestamptz)
4. aid_stations: id (uuid), event_id (uuid, FK), name (text), sequence_order (int), distance_from_start_m (double precision), elevation_m (int), geofence_radius_m (int, default 100), cot_time (timestamptz), location_geom (geometry(PointZ, 4326))
5. runners: id (uuid), event_id (uuid, FK), bib_number (text), full_name (text), gender (M | F), nationality (text), blood_type (text), allergies (text), emergency_contact_name (text), emergency_contact_phone (text), status (RACING | AT_AID_STATION | OFF_COURSE | STATIONARY_DANGER | HYPOTHERMIA_RISK | SOS_EMERGENCY | FINISHED | DNF), distance_along_route_m (double precision, default 0), current_elevation_m (int, default 0), gap_pace_min_per_km (double precision), projected_next_cot_status (ON_TRACK | AT_RISK | MISSED), battery_pct (int, default 100), heart_rate (int, nullable), last_seen_at (timestamptz), last_position_geom (geometry(PointZ, 4326)), unique(event_id, bib_number)
6. telemetry_points: id (uuid), runner_id (uuid, FK), event_id (uuid, FK), point_geom (geometry(PointZ, 4326)), speed_kmh (double precision), is_interpolated (boolean, default false), recorded_at (timestamptz)
7. checkpoint_logs: id (uuid), runner_id (uuid, FK), aid_station_id (uuid, FK), in_time (timestamptz), out_time (timestamptz, nullable), dwell_seconds (int, nullable), unique(runner_id, aid_station_id)
8. sar_units: id (uuid), event_id (uuid, FK), callsign (text, e.g. 'SAR-ALPHA-1'), unit_type (MEDIC | SWEEPER | EVAC_TEAM), status (AVAILABLE | DISPATCHED), current_distance_m (double precision), current_geom (geometry(PointZ, 4326)), updated_at (timestamptz)
9. incidents: id (uuid), event_id (uuid, FK), runner_id (uuid, FK), type (SOS_EMERGENCY | OFF_COURSE | HYPOTHERMIA_RISK | STATIONARY_DANGER | PROJECTED_COT_MISS), severity (CRITICAL | HIGH | MEDIUM), description (text), incident_geom (geometry(PointZ, 4326)), assigned_sar_id (uuid, nullable FK sar_units), status (OPEN | DISPATCHED | RESOLVED), created_at (timestamptz), resolved_at (timestamptz, nullable)

5. Phased Execution Roadmap

• Phase 1 (Foundation, PostGIS 3D Schema, Spatial RPCs & Rinjani 100K Seeder): Scaffold Next.js 15 + TypeScript + Tailwind + Shadcn UI, enable postgis in Supabase, execute SQL migrations (LineStringZ, PointZ, GIST indexes, PostGIS RPCs for ST_LineLocatePoint, ST_LineSubstring, and ST_DWithin), implement Auth + 1-Click Demo Login, and build the Rinjani 100K realistic GPX elevation seeder + 25 runners + 3 SAR units.
• Phase 2 (Geospatial Telemetry Engine, ATGI Reconstruction & Tobler COT Predictor): Build the GPX parser, Tobler Grade-Adjusted Pace & COT calculator, Open-Meteo weather hypothermia risk scorer, batch ingestion endpoint (/api/v1/telemetry/ingest) with ATGI dead-zone interpolation, offline-first Runner Beacon (/beacon/[bibNumber]), and Vitest unit tests for ATGI & Tobler math.
• Phase 3 (Live 3D Command Center Map, Elevation Scrubber & SAR Dispatch): Build the MapLibre GL 3D Command Center (/dashboard/command/[eventId]) with slope-colored GPX route, solid vs. dashed reconstructed tracks, live runner markers, Recharts interactive Elevation Profile Scrubber, Triage Incident Panel, and nearest-SAR Medic Intercept Dispatcher.
• Phase 4 (25-Runner Chaos Race Simulator, Public Spectator Portal & Production Deploy): Build the deterministic 25-Runner Live Mountain Race Simulator (demonstrating dead-zone ATGI, off-course alert, and summit SOS), build the privacy-safe Public Spectator Live Portal (/live/[eventSlug]), configure GitHub Actions CI, write README.md with Mermaid geospatial pipeline diagram & formulas, and verify clean Vercel deployment.


---

# Decisions taken during the build (see README, "Different from the spec")
- No `SUPABASE_SERVICE_ROLE_KEY`: the server connects as `trailguard_app` and switches to `trailguard_member` for signed-in users (`asUser`), so row-level security applies to every query. `asServer` is only for the demo race and sign-in.
- TrailGuard lives only in the schemas `trailguard` and `trailguard_private`. It may share a Supabase project with other apps: never touch their schemas.
- `race_routes.route_geom` is the only course column the app writes. The trigger `compile_route()` computes the rest, including `measured_geom`, whose M value is the 3D distance from the start in metres.
- Read distances from M, never from fractions of the line's length: `locate_on_route`, `point_at`, `route_slice` and `station_at` in `0002_spatial.sql`. The course is out and back, so always pass a window (or `p_near_m`) when the runner's last distance is known.
- Geometry never travels through Drizzle. SQL helpers are in `src/lib/geo/sql.ts`; pure maths without a database is in `src/lib/geo` and `src/lib/race`.
- `src/lib/race/overview.ts` must not select medical columns. The medical card (phase 3) gets its own query.
- The demo race is simulated, not typed in: change `src/lib/demo/data.ts`, not positions. Runners 007, 014 and 021 are placed where the phase 4 simulator needs them.
- Signals (phase 2) all go through `ingest()` in `src/lib/telemetry/ingest.ts`: match, reconstruct, judge, save, in one transaction per runner with the row locked. The phase 4 simulator must use it too. Rules live in `src/lib/risk` and `src/lib/telemetry/journey.ts`, without a database.
- Alerts are changed only by `syncIncidents()` (machine) and `resolveIncident()` / `withdrawRunner()` (person). A null in `syncIncidents` means "the cause is gone"; leaving a type out means "do not touch".
- As a signed-in member, insert with raw SQL and named columns: Drizzle's `insert().values()` lists every column, and members have rights to only some.
- A runner's `last_seen_at` must always have a real point at the same moment in `telemetry_points`. Reconstruction starts from that point.
- The beacon's logic is `src/lib/beacon/engine.ts`, tested against the real endpoints in `test/beacon.test.ts`. The page only draws its state. Everything is stored on the phone before it is sent, an SOS included.
- Redis and QStash are optional and shared with other apps: every key starts with `trailguard:`. After changing a schedule, raise the version in `SCHEDULES_KEY`.
- Command center (phase 3): `src/lib/race/command.ts` reads, `src/lib/race/rescue.ts` dispatches, `src/components/command` draws. `loadLive` must stay free of medical columns; `loadMedical` is the only query that has them.
- Rescue routes come from `src/lib/geo/network.ts`, where the two passes of an out-and-back course are joined. Never compare units by course distance.
- `sar_units.status` is written only by the trigger `follow_dispatch()` in `0005_dispatch.sql`. Change the incident, and the unit follows.
- MapLibre loads its worker by address: `scripts/copy-map-worker.mjs` copies it to `public/maplibre` before dev and build. Map code may only be imported through `dynamic(..., { ssr: false })`; `map-style.ts` and `marks.ts` are safe anywhere.
- Simulator (phase 4): `src/lib/demo/story.ts` is a pure function from race time to signals and holds the script (`STORY`, `SCENES`). `simulator.ts` moves the race, one step per request, and must send everything through `ingest()`. There is no background process.
- A race being simulated runs on `events.sim_clock`. Anything that writes a time to a race must use it when it is set (`dispatch`, `resolveIncident`), and anything that shows "now" too.
- Starting or ending a simulation rebuilds the race under the same event id with new runners and stations. Open pages notice by `start` and reload. Remember runners by bib in the browser, not by id.
- Step under three minutes (`LONGEST_STEP_MS`), or every runner gets a gap.
- Public page: only `asPublic` and the `public_*` views, in `src/lib/race/public.ts`. Never grant `trailguard_public` a table, and never add a medical column, a contact, a position or an alert to a view. `test/live.test.ts` checks this.
- `src/components/map` is shared by the command center and the public page, so it knows nothing about alerts or medical data. Cards are passed in.
- Forecasts are in `src/lib/race/forecast.ts`, without a database. Someone with an SOS or not moving gets none.
