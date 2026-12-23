-- Phase 2: GPS ingestion, dead-zone reconstruction, beacon keys and race setup.

-- Only the built-in example race. Its beacons may walk the course without anyone standing on Rinjani.
alter table trailguard.events add column is_demo boolean not null default false;

-- Where each point falls on the course, worked out once when it arrives.
alter table trailguard.telemetry_points
  add column distance_m double precision check (distance_m >= 0),
  add column offset_m   double precision check (offset_m >= 0);

alter table trailguard.runners
  -- What this runner would run on flat ground when fresh, measured from their own track.
  add column flat_kmh         double precision check (flat_kmh > 0),
  add column next_station_eta timestamptz,
  -- The spot they have stayed within 75 m of, and since when. 75 m in 15 minutes is the 0.3 km/h that counts as not moving.
  add column stay_lat   double precision,
  add column stay_lng   double precision,
  add column stay_since timestamptz;

-- Null when the system closed the alert because its cause was gone. A person's decision is remembered, so the next
-- signal does not raise the same alert again straight away.
alter table trailguard.incidents add column resolved_by uuid references trailguard.profiles (id) on delete set null;
create index incidents_resolved_by on trailguard.incidents (resolved_by);

-- One row per stretch that was reconstructed instead of recorded. The points themselves are in telemetry_points with
-- is_interpolated = true; this keeps what someone needs to judge them.
create table trailguard.signal_gaps (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null,
  runner_id  uuid not null,
  started_at timestamptz not null,
  ended_at   timestamptz not null check (ended_at > started_at),
  from_m     double precision not null check (from_m >= 0),
  to_m       double precision not null check (to_m > from_m),
  gain_m     integer not null check (gain_m >= 0),
  confidence real not null check (confidence between 0 and 1),
  -- The exact piece of the course, bends included.
  path_geom  extensions.geometry(LineStringZ, 4326) not null,
  created_at timestamptz not null default now(),
  foreign key (runner_id, event_id) references trailguard.runners (id, event_id) on delete cascade,
  unique (runner_id, started_at)
);
create index signal_gaps_geom on trailguard.signal_gaps using gist (path_geom);
create index signal_gaps_event on trailguard.signal_gaps (event_id, ended_at desc);

-- What a device shows to send positions. With runner_id it is one runner's beacon and can only report that runner;
-- without, it is a gateway that forwards for the whole race.
create table trailguard.ingest_keys (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references trailguard.events (id) on delete cascade,
  runner_id    uuid,
  key_prefix   text not null check (char_length(key_prefix) between 4 and 20),
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  foreign key (runner_id, event_id) references trailguard.runners (id, event_id) on delete cascade
);
create index ingest_keys_event on trailguard.ingest_keys (event_id, created_at desc);
create index ingest_keys_runner on trailguard.ingest_keys (runner_id);

-- Matches a runner's positions, oldest first, to the course.
--
-- The nearest point on the line is not enough on an out-and-back course: both directions share the same trail, so near
-- a turnaround "nearest" can jump from the way out to the way back. Every piece of the course within reach offers its
-- best point, and the cheapest wins: metres away from the trail, plus 5 % of how far that is from where the runner
-- should be by now. Going backwards counts double, because races go forward but people do turn around.
create function trailguard.match_track(p_route uuid, p_points jsonb, p_last_m double precision, p_last_at timestamptz,
  p_speed_ms double precision default 1, p_corridor_m double precision default 50)
returns table (recorded_at timestamptz, distance_m double precision, offset_m double precision, is_off_course boolean, elevation_m double precision, station_id uuid)
language plpgsql stable set search_path = pg_catalog, extensions as $$
declare
  c_reach_ms constant double precision := 7;    -- 25 km/h: nobody runs a mountain faster
  c_slack_m  constant double precision := 300;  -- how far back or ahead of that a signal may still land
  v_route    trailguard.race_routes;
  v_point    record;
  v_pt       geometry;
  v_flat     geometry;
  v_hit      record;
  v_secs     double precision;
  v_expected double precision;
  v_from     double precision;
  v_to       double precision;
  v_piece    double precision;
begin
  select * into v_route from trailguard.race_routes r where r.id = p_route;
  if not found then return; end if;
  for v_point in select x.at, x.lat, x.lng from jsonb_to_recordset(p_points) as x (at timestamptz, lat double precision, lng double precision) order by x.at loop
    v_pt := st_setsrid(st_makepoint(v_point.lng, v_point.lat), 4326);
    v_flat := st_transform(v_pt, st_srid(v_route.measured_geom));
    v_secs := greatest(extract(epoch from v_point.at - p_last_at), 0);
    v_expected := least(p_last_m + v_secs * p_speed_ms, v_route.total_distance_m);

    -- First what the runner can have reached, then, if that is not on the trail, the whole course.
    for v_try in 1..2 loop
      v_from := case v_try when 1 then greatest(p_last_m - c_slack_m, 0) else 0 end;
      v_to := case v_try when 1 then least(p_last_m + v_secs * c_reach_ms + c_slack_m, v_route.total_distance_m) else v_route.total_distance_m end;
      -- Short pieces keep a turnaround from hiding inside one; a long search uses longer ones to stay quick.
      v_piece := greatest(100, (v_to - v_from) / 60);
      select st_m(c.hit) as m, st_z(c.hit) as z, st_distance(st_force2d(st_transform(c.hit, 4326))::geography, v_pt::geography) as away into v_hit
      from (
        select st_lineinterpolatepoint(l.line, st_linelocatepoint(l.line, v_flat)) as hit
        -- Pieces are counted from the last known distance, so none of them holds both the trail behind the runner and the
        -- same trail coming back.
        from generate_series(floor((v_from - p_last_m) / v_piece)::integer, floor((v_to - p_last_m) / v_piece)::integer) as piece (n),
          lateral (select st_geometryn(st_locatebetween(v_route.measured_geom, greatest(p_last_m + n * v_piece, v_from), least(p_last_m + (n + 1) * v_piece, v_to)), 1) as line) l
        where st_geometrytype(l.line) = 'ST_LineString'
      ) c
      order by st_distance(c.hit, v_flat) + 0.05 * abs(st_m(c.hit) - v_expected) * (case when st_m(c.hit) < p_last_m then 2 else 1 end)
      limit 1;
      exit when v_hit.away <= p_corridor_m or not st_dwithin(v_pt::geography, v_route.route_geom::geography, p_corridor_m);
    end loop;

    recorded_at := v_point.at;
    distance_m := v_hit.m;
    offset_m := v_hit.away;
    is_off_course := v_hit.away > p_corridor_m;
    elevation_m := v_hit.z;
    -- A camp that serves twice is told apart by distance, and so are a start and a finish in the same place.
    station_id := (select s.id from trailguard.aid_stations s
      where s.event_id = v_route.event_id and abs(s.distance_from_start_m - v_hit.m) < s.geofence_radius_m + 1000
        and st_dwithin(s.location_geom::geography, v_pt::geography, s.geofence_radius_m)
      order by abs(s.distance_from_start_m - v_hit.m) limit 1);
    return next;
    p_last_m := v_hit.m;
    p_last_at := greatest(v_point.at, p_last_at);
  end loop;
end $$;

-- Closes what only the clock can decide: stations that shut without a runner, and races past their last cut-off.
-- A runner without signal sends nothing, so no incoming packet would ever notice.
create function trailguard_private.sweep(p_now timestamptz default now())
returns table (started integer, missed integer, completed integer)
language plpgsql security definer set search_path = pg_catalog, extensions as $$
begin
  update trailguard.events set status = 'LIVE' where status = 'UPCOMING' and start_time <= p_now;
  get diagnostics started = row_count;

  with late as (
    select distinct on (r.id) r.id, r.event_id, r.last_position_geom, s.name, s.cot_time, s.location_geom
    from trailguard.runners r
    join trailguard.events e on e.id = r.event_id and e.status = 'LIVE'
    join trailguard.aid_stations s on s.event_id = r.event_id and s.distance_from_start_m > r.distance_along_route_m
    where r.status not in ('FINISHED', 'DNF')
      and not exists (select from trailguard.checkpoint_logs l where l.runner_id = r.id and l.aid_station_id = s.id)
    order by r.id, s.sequence_order
  ), closed as (
    update trailguard.runners r set projected_next_cot_status = 'MISSED'
    from late where r.id = late.id and late.cot_time < p_now and r.projected_next_cot_status <> 'MISSED' returning r.id
  ), raised as (
    insert into trailguard.incidents (event_id, runner_id, type, severity, description, incident_geom, created_at)
    select late.event_id, late.id, 'PROJECTED_COT_MISS', 'MEDIUM', format('%s has closed and this runner has not checked in.', late.name),
      coalesce(late.last_position_geom, late.location_geom), p_now
    from late where late.cot_time < p_now
      and not exists (select from trailguard.incidents i where i.runner_id = late.id and i.type = 'PROJECTED_COT_MISS'
        and (i.status <> 'RESOLVED' or (i.resolved_by is not null and i.resolved_at > late.cot_time)))
    returning id
  )
  select count(*) into missed from raised;

  update trailguard.events e set status = 'COMPLETED'
  where e.status = 'LIVE' and exists (select from trailguard.aid_stations s where s.event_id = e.id and s.kind = 'FINISH' and s.cot_time < p_now - interval '1 hour');
  get diagnostics completed = row_count;
  delete from trailguard_private.rate_limits where window_start < p_now - interval '1 day';
  return next;
end $$;

-- Access -------------------------------------------------------------------------------------------------------
alter table trailguard.signal_gaps enable row level security;
alter table trailguard.ingest_keys enable row level security;
grant select, insert, update, delete on trailguard.signal_gaps, trailguard.ingest_keys to trailguard_app;
create policy server_all on trailguard.signal_gaps for all to trailguard_app using (true) with check (true);
create policy server_all on trailguard.ingest_keys for all to trailguard_app using (true) with check (true);

grant select on trailguard.signal_gaps to trailguard_member;
-- Everything about a key except its hash.
grant select (id, event_id, runner_id, key_prefix, last_used_at, revoked_at, created_at) on trailguard.ingest_keys to trailguard_member;
grant insert (event_id, runner_id, key_prefix, key_hash), update (revoked_at) on trailguard.ingest_keys to trailguard_member;

-- Setting up a race. Measured columns, telemetry and check-ins stay out of reach: only the server writes those.
grant insert (id, organizer_id, title, slug, location, time_zone, start_time), update (title, location, time_zone, start_time), delete on trailguard.events to trailguard_member;
grant insert (event_id, name, attribution, route_geom) on trailguard.race_routes to trailguard_member;
grant insert (event_id, kind, name, sequence_order, distance_from_start_m, elevation_m, geofence_radius_m, cot_time, gear_note, location_geom), delete,
  update (name, sequence_order, distance_from_start_m, elevation_m, geofence_radius_m, cot_time, gear_note, location_geom) on trailguard.aid_stations to trailguard_member;
grant insert (event_id, bib_number, full_name, gender, nationality, blood_type, allergies, emergency_contact_name, emergency_contact_phone), delete,
  update (status) on trailguard.runners to trailguard_member;
grant update (status, resolved_at, resolved_by) on trailguard.incidents to trailguard_member;

create policy organizer_insert on trailguard.events for insert to trailguard_member with check (organizer_id = (select trailguard_private.uid()));
create policy organizer_update on trailguard.events for update to trailguard_member using (organizer_id = (select trailguard_private.uid())) with check (organizer_id = (select trailguard_private.uid()));
create policy organizer_delete on trailguard.events for delete to trailguard_member using (organizer_id = (select trailguard_private.uid()));
do $$ declare t text; begin
  foreach t in array array['signal_gaps', 'ingest_keys'] loop
    execute format('create policy organizer_read on trailguard.%I for select to trailguard_member using (event_id = any ((select trailguard_private.my_events())::uuid[]))', t);
  end loop;
  foreach t in array array['race_routes', 'aid_stations', 'runners', 'ingest_keys'] loop
    execute format('create policy organizer_insert on trailguard.%I for insert to trailguard_member with check (event_id = any ((select trailguard_private.my_events())::uuid[]))', t);
  end loop;
  foreach t in array array['aid_stations', 'runners', 'ingest_keys', 'incidents'] loop
    execute format('create policy organizer_update on trailguard.%I for update to trailguard_member using (event_id = any ((select trailguard_private.my_events())::uuid[])) with check (event_id = any ((select trailguard_private.my_events())::uuid[]))', t);
  end loop;
  foreach t in array array['aid_stations', 'runners'] loop
    execute format('create policy organizer_delete on trailguard.%I for delete to trailguard_member using (event_id = any ((select trailguard_private.my_events())::uuid[]))', t);
  end loop;
end $$;

revoke execute on function trailguard.match_track(uuid, jsonb, double precision, timestamptz, double precision, double precision), trailguard_private.sweep(timestamptz) from public;
grant execute on function trailguard.match_track(uuid, jsonb, double precision, timestamptz, double precision, double precision) to trailguard_app, trailguard_member;
grant execute on function trailguard_private.sweep(timestamptz) to trailguard_app;
