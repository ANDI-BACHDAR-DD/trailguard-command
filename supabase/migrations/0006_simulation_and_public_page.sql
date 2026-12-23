-- Phase 4: the simulated race, and the page for family and spectators.

alter table trailguard.events
  -- On only after the organizer says so. The example race always is.
  add column is_public     boolean not null default false,
  -- A simulated race runs on its own clock. sim_from is where it began, sim_clock where it is, and sim_ticked_at when, in
  -- real time, it was last moved on.
  add column sim_from      timestamptz,
  add column sim_clock     timestamptz,
  add column sim_ticked_at timestamptz,
  add check (num_nonnulls(sim_from, sim_clock, sim_ticked_at) in (0, 3)),
  add check (sim_from is null or is_demo);
update trailguard.events set is_public = true where is_demo;
grant update (is_public) on trailguard.events to trailguard_member;

-- As before, except that a simulated race is left alone: by its own clock, no station has closed yet.
create or replace function trailguard_private.sweep(p_now timestamptz default now())
returns table (started integer, missed integer, completed integer)
language plpgsql security definer set search_path = pg_catalog, extensions as $$
begin
  update trailguard.events set status = 'LIVE' where status = 'UPCOMING' and start_time <= p_now;
  get diagnostics started = row_count;

  with late as (
    select distinct on (r.id) r.id, r.event_id, r.last_position_geom, s.name, s.cot_time, s.location_geom
    from trailguard.runners r
    join trailguard.events e on e.id = r.event_id and e.status = 'LIVE' and e.sim_clock is null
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

-- Spectators are served by a role of their own that can read these views and nothing else. It has no right to any table,
-- so a mistake in the app's code cannot publish a blood type: PostgreSQL would refuse the query.
do $$ begin
  if not exists (select from pg_roles where rolname = 'trailguard_public') then create role trailguard_public nologin; end if;
end $$;
grant trailguard_public to trailguard_app;
grant usage on schema trailguard to trailguard_public;

create view trailguard.public_races with (security_barrier) as
  select e.id, e.slug, e.title, e.location, e.time_zone, e.start_time, e.status, e.sim_clock as clock
  from trailguard.events e where e.is_public;

create view trailguard.public_courses with (security_barrier) as
  select r.event_id, r.total_distance_m, r.elevation_gain_m, r.attribution, r.elevation_profile,
    (select jsonb_agg(jsonb_build_array(round(extensions.st_x(d.geom)::numeric, 6), round(extensions.st_y(d.geom)::numeric, 6), round(extensions.st_z(d.geom)::numeric, 1), round(extensions.st_m(d.geom)::numeric, 1)) order by d.path)
       from extensions.st_dumppoints(extensions.st_transform(r.measured_geom, 4326)) d) as vertices
  from trailguard.race_routes r join trailguard.events e on e.id = r.event_id and e.is_public;

create view trailguard.public_stations with (security_barrier) as
  select s.id, s.event_id, s.kind, s.name, s.sequence_order, s.distance_from_start_m, s.elevation_m, s.geofence_radius_m, s.cot_time,
    extensions.st_y(s.location_geom) as lat, extensions.st_x(s.location_geom) as lng
  from trailguard.aid_stations s join trailguard.events e on e.id = s.event_id and e.is_public;

-- What a family should learn from a phone call and not from a web page is not here: an SOS, a cold risk, being off course
-- or not moving all read "RACING", and there is no position, only how far along the course someone is.
create view trailguard.public_runners with (security_barrier) as
  select r.id, r.event_id, r.bib_number, r.full_name, r.gender, r.nationality, r.distance_along_route_m, r.last_seen_at, r.next_station_eta,
    case when r.status in ('FINISHED', 'DNF', 'AT_AID_STATION') then r.status::text else 'RACING' end as status
  from trailguard.runners r join trailguard.events e on e.id = r.event_id and e.is_public;

create view trailguard.public_checkins with (security_barrier) as
  select l.event_id, l.runner_id, l.aid_station_id, l.in_time
  from trailguard.checkpoint_logs l join trailguard.events e on e.id = l.event_id and e.is_public;

revoke all on trailguard.public_races, trailguard.public_courses, trailguard.public_stations, trailguard.public_runners, trailguard.public_checkins from public;
grant select on trailguard.public_races, trailguard.public_courses, trailguard.public_stations, trailguard.public_runners, trailguard.public_checkins to trailguard_public;
