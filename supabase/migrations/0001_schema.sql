-- TrailGuard lives in its own schemas, so it can share a Supabase project with other apps.
--   trailguard          what the app reads and writes, and the spatial functions it calls
--   trailguard_private  helpers and counters that only the server uses
-- PostGIS goes into the schema where Supabase keeps its extensions, away from every app's tables.
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

create schema trailguard;
create schema trailguard_private;

create type trailguard.event_status    as enum ('UPCOMING', 'LIVE', 'COMPLETED');
create type trailguard.station_kind    as enum ('AID_STATION', 'FINISH');
create type trailguard.runner_status   as enum ('RACING', 'AT_AID_STATION', 'OFF_COURSE', 'STATIONARY_DANGER', 'HYPOTHERMIA_RISK', 'SOS_EMERGENCY', 'FINISHED', 'DNF');
create type trailguard.cot_status      as enum ('ON_TRACK', 'AT_RISK', 'MISSED');
create type trailguard.sar_type        as enum ('MEDIC', 'SWEEPER', 'EVAC_TEAM');
create type trailguard.sar_status      as enum ('AVAILABLE', 'DISPATCHED');
create type trailguard.incident_type   as enum ('SOS_EMERGENCY', 'OFF_COURSE', 'HYPOTHERMIA_RISK', 'STATIONARY_DANGER', 'PROJECTED_COT_MISS');
create type trailguard.severity        as enum ('CRITICAL', 'HIGH', 'MEDIUM');
create type trailguard.incident_status as enum ('OPEN', 'DISPATCHED', 'RESOLVED');

create table trailguard.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  email          text not null check (email = lower(email) and char_length(email) <= 254),
  full_name      text not null check (char_length(full_name) between 1 and 80),
  -- Set only on the shared demo account: when its race was last rebuilt.
  demo_seeded_at timestamptz,
  created_at     timestamptz not null default now()
);

create table trailguard.events (
  id           uuid primary key default gen_random_uuid(),
  organizer_id uuid not null references trailguard.profiles (id) on delete cascade,
  title        text not null check (char_length(title) between 1 and 120),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  location     text not null check (char_length(location) between 1 and 120),
  -- Race clocks are read on the mountain, so times are shown in the event's own zone.
  time_zone    text not null default 'UTC' check (char_length(time_zone) <= 60),
  start_time   timestamptz not null,
  status       trailguard.event_status not null default 'UPCOMING',
  created_at   timestamptz not null default now()
);
create index events_organizer on trailguard.events (organizer_id, start_time desc);

-- One course per event. Only name, attribution and route_geom are written by the app: every other column is computed
-- from route_geom by the trigger in 0002, so a course and its distances can never disagree.
create table trailguard.race_routes (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null unique references trailguard.events (id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 120),
  attribution       text not null default '' check (char_length(attribution) <= 200),
  total_distance_m  double precision not null check (total_distance_m > 0),
  elevation_gain_m  integer not null check (elevation_gain_m >= 0),
  elevation_loss_m  integer not null check (elevation_loss_m >= 0),
  route_geom        extensions.geometry(LineStringZ, 4326) not null,
  -- The same line in metres (the course's own UTM zone). M is the 3D distance from the start, so "how far along" is
  -- read straight off the line.
  measured_geom     extensions.geometry(LineStringZM) not null,
  -- [{ dist_m, ele_m, lat, lng, grade_pct }] every 100 m. grade_pct is the slope of the 100 m that follow.
  elevation_profile jsonb not null check (jsonb_typeof(elevation_profile) = 'array'),
  created_at        timestamptz not null default now()
);
create index race_routes_geom on trailguard.race_routes using gist (route_geom);
create index race_routes_measured on trailguard.race_routes using gist (measured_geom);

create table trailguard.aid_stations (
  id                    uuid primary key default gen_random_uuid(),
  event_id              uuid not null references trailguard.events (id) on delete cascade,
  kind                  trailguard.station_kind not null default 'AID_STATION',
  name                  text not null check (char_length(name) between 1 and 80),
  sequence_order        integer not null check (sequence_order > 0),
  distance_from_start_m double precision not null check (distance_from_start_m >= 0),
  elevation_m           integer not null,
  geofence_radius_m     integer not null default 100 check (geofence_radius_m between 10 and 1000),
  cot_time              timestamptz not null,
  gear_note             text check (char_length(gear_note) <= 200),
  location_geom         extensions.geometry(PointZ, 4326) not null,
  unique (event_id, sequence_order),
  unique (id, event_id)
);
create index aid_stations_geom on trailguard.aid_stations using gist (location_geom);

create table trailguard.runners (
  id                        uuid primary key default gen_random_uuid(),
  event_id                  uuid not null references trailguard.events (id) on delete cascade,
  bib_number                text not null check (bib_number ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$' and char_length(bib_number) <= 20),
  full_name                 text not null check (char_length(full_name) between 1 and 80),
  gender                    text not null check (gender in ('M', 'F')),
  nationality               text not null check (nationality ~ '^[A-Z]{3}$'),
  -- For medics only. Nothing public may ever select these four.
  blood_type                text check (blood_type in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  allergies                 text check (char_length(allergies) <= 200),
  emergency_contact_name    text check (char_length(emergency_contact_name) <= 80),
  emergency_contact_phone   text check (char_length(emergency_contact_phone) <= 30),
  status                    trailguard.runner_status not null default 'RACING',
  distance_along_route_m    double precision not null default 0 check (distance_along_route_m >= 0),
  current_elevation_m       integer not null default 0,
  gap_pace_min_per_km       double precision check (gap_pace_min_per_km > 0),
  projected_next_cot_status trailguard.cot_status not null default 'ON_TRACK',
  battery_pct               integer not null default 100 check (battery_pct between 0 and 100),
  heart_rate                integer check (heart_rate between 20 and 250),
  last_seen_at              timestamptz,
  last_position_geom        extensions.geometry(PointZ, 4326),
  unique (event_id, bib_number),
  unique (id, event_id)
);
create index runners_position on trailguard.runners using gist (last_position_geom);
create index runners_progress on trailguard.runners (event_id, distance_along_route_m desc);

create table trailguard.telemetry_points (
  id              uuid primary key default gen_random_uuid(),
  runner_id       uuid not null,
  event_id        uuid not null,
  point_geom      extensions.geometry(PointZ, 4326) not null,
  speed_kmh       double precision check (speed_kmh >= 0),
  is_interpolated boolean not null default false,
  recorded_at     timestamptz not null,
  -- Both columns together, so a point can never be filed under a runner from another race.
  foreign key (runner_id, event_id) references trailguard.runners (id, event_id) on delete cascade,
  -- A beacon that resends a batch after a dropped connection must not create the same point twice.
  unique (runner_id, recorded_at)
);
create index telemetry_points_geom on trailguard.telemetry_points using gist (point_geom);
create index telemetry_points_event on trailguard.telemetry_points (event_id, recorded_at desc);

create table trailguard.checkpoint_logs (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null,
  runner_id      uuid not null,
  aid_station_id uuid not null,
  in_time        timestamptz not null,
  out_time       timestamptz check (out_time >= in_time),
  dwell_seconds  integer generated always as (extract(epoch from out_time - in_time)::integer) stored,
  foreign key (runner_id, event_id) references trailguard.runners (id, event_id) on delete cascade,
  foreign key (aid_station_id, event_id) references trailguard.aid_stations (id, event_id) on delete cascade,
  unique (runner_id, aid_station_id)
);
create index checkpoint_logs_station on trailguard.checkpoint_logs (aid_station_id, in_time);

create table trailguard.sar_units (
  id                 uuid primary key default gen_random_uuid(),
  event_id           uuid not null references trailguard.events (id) on delete cascade,
  callsign           text not null check (char_length(callsign) between 1 and 30),
  unit_type          trailguard.sar_type not null,
  status             trailguard.sar_status not null default 'AVAILABLE',
  current_distance_m double precision not null default 0 check (current_distance_m >= 0),
  current_geom       extensions.geometry(PointZ, 4326) not null,
  updated_at         timestamptz not null default now(),
  unique (event_id, callsign),
  unique (id, event_id)
);
create index sar_units_geom on trailguard.sar_units using gist (current_geom);

create table trailguard.incidents (
  id              uuid primary key default gen_random_uuid(),
  event_id        uuid not null references trailguard.events (id) on delete cascade,
  runner_id       uuid not null,
  type            trailguard.incident_type not null,
  severity        trailguard.severity not null,
  description     text not null check (char_length(description) between 1 and 500),
  incident_geom   extensions.geometry(PointZ, 4326) not null,
  assigned_sar_id uuid,
  status          trailguard.incident_status not null default 'OPEN',
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  foreign key (runner_id, event_id) references trailguard.runners (id, event_id) on delete cascade,
  -- A unit with incidents to its name cannot be deleted. Deferred, so deleting a whole event still can remove both.
  foreign key (assigned_sar_id, event_id) references trailguard.sar_units (id, event_id) deferrable initially deferred,
  check ((status = 'RESOLVED') = (resolved_at is not null)),
  check (status <> 'DISPATCHED' or assigned_sar_id is not null)
);
create index incidents_geom on trailguard.incidents using gist (incident_geom);
create index incidents_event on trailguard.incidents (event_id, status, created_at desc);
create index incidents_runner on trailguard.incidents (runner_id);
create index incidents_sar on trailguard.incidents (assigned_sar_id);
-- One open alert of each kind per runner: a runner who stays off course updates it instead of raising a new one every ping.
create unique index incidents_one_active on trailguard.incidents (runner_id, type) where status <> 'RESOLVED';

create table trailguard_private.rate_limits (
  key          text not null,
  window_start timestamptz not null,
  hits         integer not null default 1,
  primary key (key, window_start)
);
