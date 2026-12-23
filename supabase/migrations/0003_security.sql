-- Access model:
--   trailguard_app     the server's login role: the demo race, and later telemetry from beacons.
--   trailguard_member  no login. The server switches to it (SET LOCAL ROLE) for every query made for a signed-in user,
--                      and row-level security limits it to the races that person organizes.
--   anon, authenticated  Supabase's browser roles get nothing. The schemas are not exposed through the Data API,
--                      and even if they were, these roles have no grants on them.
do $$ begin
  if not exists (select from pg_roles where rolname = 'trailguard_member') then create role trailguard_member nologin; end if;
  if not exists (select from pg_roles where rolname = 'trailguard_app') then create role trailguard_app login noinherit; end if;
end $$;
grant trailguard_member to trailguard_app;

revoke all on schema trailguard, trailguard_private from public;
grant usage on schema trailguard, trailguard_private, extensions to trailguard_app, trailguard_member;

create function trailguard_private.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- The caller's races as an array. Policies wrap it in a scalar subquery, so PostgreSQL runs it once per statement
-- instead of once per row. SECURITY DEFINER, so policies on other tables do not run the events policy again.
create function trailguard_private.my_events() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(id), '{}') from trailguard.events where organizer_id = trailguard_private.uid()
$$;

-- Counts one hit and says whether the caller is still within the limit.
create function trailguard_private.hit_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean language sql security definer set search_path = '' as $$
  insert into trailguard_private.rate_limits as r (key, window_start)
  values (p_key, to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds))
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits <= p_limit;
$$;

alter table trailguard_private.rate_limits enable row level security;

-- Signed-in organizers can read their own races and rename themselves. Writing comes with the features that need it.
do $$ declare t text; begin
  foreach t in array array['profiles', 'events', 'race_routes', 'aid_stations', 'runners', 'telemetry_points', 'checkpoint_logs', 'sar_units', 'incidents'] loop
    execute format('alter table trailguard.%I enable row level security', t);
    execute format('grant select on trailguard.%I to trailguard_member', t);
    execute format('grant select, insert, update, delete on trailguard.%I to trailguard_app', t);
    execute format('create policy server_all on trailguard.%I for all to trailguard_app using (true) with check (true)', t);
    if t not in ('profiles', 'events') then
      execute format('create policy organizer_read on trailguard.%I for select to trailguard_member using (event_id = any ((select trailguard_private.my_events())::uuid[]))', t);
    end if;
  end loop;
end $$;
grant update (full_name) on trailguard.profiles to trailguard_member;

create policy own_read on trailguard.profiles for select to trailguard_member using (id = (select trailguard_private.uid()));
create policy own_update on trailguard.profiles for update to trailguard_member
  using (id = (select trailguard_private.uid())) with check (id = (select trailguard_private.uid()));
create policy organizer_read on trailguard.events for select to trailguard_member using (organizer_id = (select trailguard_private.uid()));

-- Accounts ----------------------------------------------------------------------------------------------------
-- Supabase Auth may be shared with other apps, so there is no sign-up trigger. The profile is made on the first visit
-- to the dashboard, by this function.
create function trailguard_private.ensure_profile(p_user uuid, p_email text, p_name text) returns void
language sql security definer set search_path = '' as $$
  insert into trailguard.profiles (id, email, full_name)
  values (p_user, lower(p_email), left(coalesce(nullif(trim(p_name), ''), split_part(p_email, '@', 1)), 80))
  on conflict (id) do nothing;
$$;

-- Everyone who presses the demo button shares one account. Without this, a visitor could change its password or
-- email and lock out the next one.
create function trailguard_private.protect_demo_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(old.raw_app_meta_data ->> 'app', '') = 'trailguard' and coalesce(old.raw_app_meta_data ->> 'demo', '') = 'true' and (
       new.encrypted_password is distinct from old.encrypted_password
    or new.email              is distinct from old.email
    or coalesce(new.email_change, '') <> ''
    or coalesce(new.phone_change, '') <> '') then
    raise exception 'The demo account cannot be changed';
  end if;
  return new;
end $$;
create trigger trailguard_protect_demo_user before update on auth.users
  for each row execute function trailguard_private.protect_demo_user();

-- Functions are executable by everyone unless told otherwise.
revoke execute on all functions in schema trailguard, trailguard_private from public;
grant execute on all functions in schema trailguard to trailguard_app, trailguard_member;
grant execute on function trailguard_private.uid(), trailguard_private.my_events() to trailguard_app, trailguard_member;
grant execute on function trailguard_private.hit_rate_limit(text, integer, integer), trailguard_private.ensure_profile(uuid, text, text) to trailguard_app;
grant usage on schema trailguard_private to supabase_auth_admin;
grant execute on function trailguard_private.protect_demo_user() to supabase_auth_admin;
