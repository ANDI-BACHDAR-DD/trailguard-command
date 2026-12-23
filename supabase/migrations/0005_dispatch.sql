-- Phase 3: sending rescue units to alerts.

alter table trailguard.incidents
  add column dispatched_at timestamptz,
  -- When the unit should get there, worked out from the trail between them at the moment it was sent.
  add column arrival_eta   timestamptz,
  add check (status <> 'DISPATCHED' or (dispatched_at is not null and arrival_eta is not null));

-- A unit is in one place. Two people who send the same one at the same moment: the second gets an error, not a promise.
create unique index incidents_one_per_unit on trailguard.incidents (assigned_sar_id) where status = 'DISPATCHED';

-- A unit is busy exactly as long as an alert says it is on its way. Closing the alert, calling the unit back, or
-- deleting the runner all end that, whoever does it and through whatever code. After a closed alert the unit is where
-- the runner was; after a recall it is still where it was reported last.
create function trailguard_private.follow_dispatch() returns trigger
language plpgsql security definer set search_path = pg_catalog, extensions as $$
begin
  if tg_op <> 'DELETE' and new.status = 'DISPATCHED' then
    if old.status <> 'DISPATCHED' then
      update trailguard.sar_units set status = 'DISPATCHED', updated_at = now() where id = new.assigned_sar_id;
    end if;
  elsif old.status = 'DISPATCHED' then
    update trailguard.sar_units u set status = 'AVAILABLE', updated_at = now(),
      current_geom = case when tg_op = 'UPDATE' and new.status = 'RESOLVED' then new.incident_geom else u.current_geom end,
      current_distance_m = case when tg_op = 'UPDATE' and new.status = 'RESOLVED'
        then coalesce((select r.distance_along_route_m from trailguard.runners r where r.id = new.runner_id), u.current_distance_m) else u.current_distance_m end
    where u.id = old.assigned_sar_id;
  end if;
  return null;
end $$;
create trigger follow_dispatch after update of status or delete on trailguard.incidents
  for each row execute function trailguard_private.follow_dispatch();
revoke execute on function trailguard_private.follow_dispatch() from public;

-- The course as the map and the rescue router need it: every bend, with the distance from the start at each.
create function trailguard.route_vertices(p_route uuid) returns jsonb
language sql stable set search_path = pg_catalog, extensions as $$
  select jsonb_agg(jsonb_build_array(round(st_x(d.geom)::numeric, 6), round(st_y(d.geom)::numeric, 6), round(st_z(d.geom)::numeric, 1), round(st_m(d.geom)::numeric, 1)) order by d.path)
  from trailguard.race_routes r, lateral st_dumppoints(st_transform(r.measured_geom, 4326)) d
  where r.id = p_route
$$;
revoke execute on function trailguard.route_vertices(uuid) from public;
grant execute on function trailguard.route_vertices(uuid) to trailguard_app, trailguard_member;

-- Organizers send units and manage them. A unit's status is not theirs to write: the trigger keeps it true.
grant update (assigned_sar_id, dispatched_at, arrival_eta) on trailguard.incidents to trailguard_member;
grant insert (event_id, callsign, unit_type, current_distance_m, current_geom), delete on trailguard.sar_units to trailguard_member;
create policy organizer_insert on trailguard.sar_units for insert to trailguard_member with check (event_id = any ((select trailguard_private.my_events())::uuid[]));
create policy organizer_delete on trailguard.sar_units for delete to trailguard_member using (event_id = any ((select trailguard_private.my_events())::uuid[]));
