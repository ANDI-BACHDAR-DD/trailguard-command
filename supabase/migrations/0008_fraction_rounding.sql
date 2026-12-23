-- ST_LineLocatePoint adds up lengths and divides by their sum, which can come out as 1.0000000000000002 at the end of a
-- piece. ST_LineInterpolatePoint refuses anything above 1, so a runner in the wrong place could not send a signal at all.
-- Both functions are as before, with the fraction kept between 0 and 1.
create or replace function trailguard.locate_on_route(p_route uuid, p_lng double precision, p_lat double precision,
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
                     then st_lineinterpolatepoint(p.line, least(greatest(st_linelocatepoint(p.line, st_transform(p.pt, st_srid(p.line))), 0), 1)) end as hit
    from part p
  )
  select st_m(n.hit), st_distance(n.pt::geography, n.route_geom::geography),
         not st_dwithin(n.pt::geography, n.route_geom::geography, p_corridor_m),
         st_z(n.hit), st_force3dz(st_transform(n.hit, 4326))
  from nearest n where n.hit is not null
$$;

create or replace function trailguard.match_track(p_route uuid, p_points jsonb, p_last_m double precision, p_last_at timestamptz,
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
        select st_lineinterpolatepoint(l.line, least(greatest(st_linelocatepoint(l.line, v_flat), 0), 1)) as hit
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
