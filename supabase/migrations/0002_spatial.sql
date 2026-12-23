-- Linear referencing: turning a GPS position into "km 31.4 of the course" and back.
--
-- The functions are security invoker, so row-level security decides which courses a caller can measure against.
-- Each one pins its search_path: PostGIS lives in the extensions schema, and nothing else may be picked up by name.

-- Fills every derived column of a course from route_geom.
--   distance   3D: geodesic distance on the ellipsoid, combined with the height difference
--   climb      ignores wiggles under 5 m, or elevation-model noise would add hundreds of metres that nobody runs
create function trailguard_private.compile_route() returns trigger
language plpgsql set search_path = pg_catalog, extensions as $$
declare
  c_sample constant double precision := 100;
  c_noise  constant double precision := 5;
  v_centre geometry := st_centroid(st_envelope(new.route_geom));
  -- The UTM zone the course lies in. Metres there are true to about 0.04 %, and only ever used to find the nearest point.
  v_srid   integer := (case when st_y(v_centre) < 0 then 32700 else 32600 end) + least(60, floor((st_x(v_centre) + 180) / 6)::integer + 1);
  v_point  geometry;
  v_flat   geometry;
  v_prev   geometry;
  v_line   geometry[] := '{}';
  v_total  double precision := 0;
  v_step   double precision;
  v_rise   double precision;
  v_gain   double precision := 0;
  v_loss   double precision := 0;
  v_ref    double precision;
  v_next   double precision := 0;
  v_part   double precision;
  s_dist   double precision[] := '{}';
  s_ele    double precision[] := '{}';
  s_lng    double precision[] := '{}';
  s_lat    double precision[] := '{}';
begin
  if st_xmin(new.route_geom) < -180 or st_xmax(new.route_geom) > 180 or st_ymin(new.route_geom) < -80 or st_ymax(new.route_geom) > 84 then
    raise exception 'The course has coordinates outside the area this map projection covers' using errcode = '22023';
  end if;

  for v_point in select d.geom from st_dumppoints(new.route_geom) d order by d.path loop
    v_flat := st_transform(v_point, v_srid);
    if v_prev is null then
      v_ref := st_z(v_point);
    else
      v_rise := st_z(v_point) - st_z(v_prev);
      v_step := sqrt(st_distance(v_prev::geography, v_point::geography) ^ 2 + v_rise ^ 2);
      -- Repeated points add no distance, and M has to keep increasing for a distance to mean one place.
      continue when v_step < 0.01;
      while v_next <= v_total + v_step loop
        v_part := (v_next - v_total) / v_step;
        s_dist := s_dist || v_next;
        s_ele  := s_ele || st_z(v_prev) + v_part * v_rise;
        s_lng  := s_lng || st_x(v_prev) + v_part * (st_x(v_point) - st_x(v_prev));
        s_lat  := s_lat || st_y(v_prev) + v_part * (st_y(v_point) - st_y(v_prev));
        v_next := v_next + c_sample;
      end loop;
      v_total := v_total + v_step;
      if abs(st_z(v_point) - v_ref) >= c_noise then
        v_gain := v_gain + greatest(st_z(v_point) - v_ref, 0);
        v_loss := v_loss + greatest(v_ref - st_z(v_point), 0);
        v_ref  := st_z(v_point);
      end if;
    end if;
    v_line := v_line || st_makepoint(st_x(v_flat), st_y(v_flat), st_z(v_point), v_total);
    v_prev := v_point;
  end loop;
  if v_total < 1 then
    raise exception 'The course needs at least two different points' using errcode = '22023';
  end if;
  if v_total > s_dist[cardinality(s_dist)] then
    s_dist := s_dist || v_total;
    s_ele  := s_ele || st_z(v_prev);
    s_lng  := s_lng || st_x(v_prev);
    s_lat  := s_lat || st_y(v_prev);
  end if;

  new.measured_geom    := st_setsrid(st_makeline(v_line), v_srid);
  new.total_distance_m := v_total;
  new.elevation_gain_m := round(v_gain);
  new.elevation_loss_m := round(v_loss);
  new.elevation_profile := (
    select jsonb_agg(jsonb_build_object(
      'dist_m', round(p.dist::numeric, 1), 'ele_m', round(p.ele::numeric, 1), 'lat', round(p.lat::numeric, 6), 'lng', round(p.lng::numeric, 6),
      -- Rise over horizontal distance, which is what Tobler's formula takes.
      'grade_pct', coalesce(round((100 * p.rise / sqrt(greatest(p.run ^ 2 - p.rise ^ 2, 1)))::numeric, 1), 0)) order by p.dist)
    from (
      select dist, ele, lat, lng, lead(ele) over w - ele as rise, lead(dist) over w - dist as run
      from unnest(s_dist, s_ele, s_lat, s_lng) as s (dist, ele, lat, lng) window w as (order by dist)
    ) p
  );
  return new;
end $$;
create trigger compile_route before insert or update on trailguard.race_routes
  for each row execute function trailguard_private.compile_route();

-- Where on the course is this GPS position?
--   distance_m    metres from the start
--   offset_m      metres to the nearest part of the course, anywhere
--   is_off_course further than p_corridor_m from it
-- On an out-and-back course most places have two answers. A window (p_from_m, p_to_m) keeps only the stretch the runner
-- can have reached since their last known distance.
create function trailguard.locate_on_route(p_route uuid, p_lng double precision, p_lat double precision,
  p_from_m double precision default null, p_to_m double precision default null, p_corridor_m double precision default 50)
returns table (distance_m double precision, offset_m double precision, is_off_course boolean, elevation_m double precision, on_route extensions.geometry)
language sql stable set search_path = pg_catalog, extensions as $$
  with input as (
    select r.route_geom, r.measured_geom, st_setsrid(st_makepoint(p_lng, p_lat), 4326) as pt,
           greatest(coalesce(p_from_m, 0), 0) as from_m, least(coalesce(p_to_m, r.total_distance_m), r.total_distance_m) as to_m
    from trailguard.race_routes r where r.id = p_route
  ), part as (
    select i.*, case when p_from_m is null and p_to_m is null then i.measured_geom
                     else st_geometryn(st_locatebetween(i.measured_geom, i.from_m, i.to_m), 1) end as line
    from input i
  ), nearest as (
    select p.*, case when st_geometrytype(p.line) = 'ST_LineString'
                     then st_lineinterpolatepoint(p.line, st_linelocatepoint(p.line, st_transform(p.pt, st_srid(p.line)))) end as hit
    from part p
  )
  select st_m(n.hit), st_distance(n.pt::geography, n.route_geom::geography),
         not st_dwithin(n.pt::geography, n.route_geom::geography, p_corridor_m),
         st_z(n.hit), st_force3dz(st_transform(n.hit, 4326))
  from nearest n where n.hit is not null
$$;

-- The position at a distance from the start. Distances outside the course give its ends.
create function trailguard.point_at(p_route uuid, p_distance_m double precision) returns extensions.geometry
language sql stable set search_path = pg_catalog, extensions as $$
  select st_force3dz(st_transform(
    case when p_distance_m <= 0 then st_startpoint(r.measured_geom)
         when p_distance_m >= r.total_distance_m then st_endpoint(r.measured_geom)
         else st_geometryn(st_locatealong(r.measured_geom, p_distance_m), 1) end, 4326))
  from trailguard.race_routes r where r.id = p_route
$$;

-- The course between two distances, as a line that bends and climbs like the trail does. This is what replaces the
-- straight line across a valley when a runner comes back from a dead zone. From high to low returns it reversed.
create function trailguard.route_slice(p_route uuid, p_from_m double precision, p_to_m double precision) returns extensions.geometry
language sql stable set search_path = pg_catalog, extensions as $$
  with cut as (
    select st_geometryn(st_locatebetween(r.measured_geom, greatest(least(p_from_m, p_to_m), 0), least(greatest(p_from_m, p_to_m), r.total_distance_m)), 1) as line
    from trailguard.race_routes r where r.id = p_route
  ), flat as (select st_force3dz(st_transform(line, 4326)) as line from cut where st_geometrytype(line) = 'ST_LineString')
  select case when p_from_m <= p_to_m then line else st_reverse(line) end from flat
$$;

-- The aid station whose geofence contains this position, if any. The same camp can serve twice on an out-and-back
-- course; p_near_m, the runner's distance along it, says which of the two visits this is.
create function trailguard.station_at(p_event uuid, p_lng double precision, p_lat double precision, p_near_m double precision default null)
returns table (id uuid, name text, sequence_order integer, away_m double precision)
language sql stable set search_path = pg_catalog, extensions as $$
  with here as (select st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography as pt)
  select s.id, s.name, s.sequence_order, st_distance(s.location_geom::geography, here.pt)
  from trailguard.aid_stations s, here
  where s.event_id = p_event and st_dwithin(s.location_geom::geography, here.pt, s.geofence_radius_m)
  order by abs(s.distance_from_start_m - p_near_m), st_distance(s.location_geom::geography, here.pt), s.sequence_order
  limit 1
$$;
