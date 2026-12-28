-- =============================================================================
-- SFMO 2027 grading portal: database schema.
--
-- Paste the whole file into Supabase -> SQL Editor -> Run. Safe to re-run: it
-- creates what is missing and replaces functions and policies in place, and it
-- never deletes contest data.
--
-- THIS DATABASE IS SHARED. The online division's site lives in the same Supabase
-- project. The two are kept apart:
--   grading (this file)  schema public, the people in public.staff, and sign-ins
--                        that end in @sfmo.local
--   online site          schema online, its own list of people, and sign-ins with
--                        a different ending
-- Nothing here may read, change or refer to the other side, and being signed in
-- is not enough for anything here: every rule asks for a row in public.staff.
-- Shared by both, so change with care: the auth schema, the extensions, the
-- supabase_realtime publication (this file only adds its own tables), the API
-- keys and the project's settings. See "Shared database" in README.md.
--
-- Space: a whole contest is well under 1 MB (one row per answer sheet, one per
-- guts set, one per Mystery Dive action; answers are text arrays). The free
-- tier's 500 MB is not a constraint.
-- =============================================================================

-- Names below carry no schema, so make sure they land in public.
do $$
begin
  if current_schema() is distinct from 'public' then
    raise exception 'Stopped: this belongs in the public schema, and the current one is %. Nothing was changed.', current_schema();
  end if;
end $$;

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Settings (one row). Admins edit these in the portal.
-- -----------------------------------------------------------------------------
create table if not exists settings (
  id                  smallint primary key default 1 check (id = 1),
  contest_name        text     not null default 'SFMO 2027',
  individual_problems smallint not null default 20,
  guts_sets           smallint not null default 6,
  guts_per_set        smallint not null default 4,
  guts_points         numeric[] not null default '{1,2,3,4,5,6}',
  freeze_minutes      smallint not null default 10,
  freeze_mode         text     not null default 'auto' check (freeze_mode in ('auto', 'frozen', 'live')),
  guts_snapshot       jsonb,                -- what the public board shows while frozen
  guts_frozen_at      timestamptz,
  md_problems         smallint not null default 15,
  md_start            numeric  not null default 200,
  md_decay            numeric  not null default 0.01,
  md_rescue           numeric  not null default 20,
  md_sabotage         numeric  not null default 10,
  md_nuke             numeric  not null default 100,
  md_salvage          numeric  not null default 10,
  w_individual        numeric  not null default 2,
  w_guts              numeric  not null default 1,
  w_mystery           numeric  not null default 1,
  best_of             smallint not null default 4,
  updated_at          timestamptz not null default now()
);
insert into settings (id) values (1) on conflict (id) do nothing;
-- Earlier drafts signed in with two shared accounts.
alter table settings drop column if exists staff_email;
alter table settings drop column if exists admin_email;

-- -----------------------------------------------------------------------------
-- Round clocks. Elapsed time is the truth and only moves forward:
--   elapsed = elapsed_before + (running ? now - started_at : 0), capped at duration
-- "+1 minute" lengthens the round rather than winding time back, so Mystery
-- Dive actions stay in order.
-- -----------------------------------------------------------------------------
create table if not exists clocks (
  round          text primary key check (round in ('guts', 'mystery')),
  duration_s     integer not null,
  running        boolean not null default false,
  started_at     timestamptz,
  elapsed_before numeric  not null default 0,
  updated_at     timestamptz not null default now()
);
insert into clocks (round, duration_s) values ('guts', 3600), ('mystery', 2700)
on conflict (round) do nothing;

-- -----------------------------------------------------------------------------
-- Answer key. Text, so fractions and radicals work; "|" separates accepted
-- alternatives. Guts point values live in settings.guts_points. 'tiebreaker'
-- has one row: the number the Individual sheet asks students to estimate.
-- -----------------------------------------------------------------------------
create table if not exists answer_key (
  round      text     not null,
  problem    smallint not null check (problem >= 1),
  answer     text,
  updated_at timestamptz not null default now(),
  primary key (round, problem)
);
alter table answer_key drop constraint if exists answer_key_round_check;
alter table answer_key add constraint answer_key_round_check
  check (round in ('individual', 'guts', 'mystery', 'tiebreaker'));

-- -----------------------------------------------------------------------------
-- Roster: teams "07" and students "07A".
-- -----------------------------------------------------------------------------
create table if not exists teams (
  team      text primary key check (team ~ '^\d{2,3}$'),
  name      text not null default '',
  dq        boolean not null default false,
  dq_reason text not null default ''
);

create table if not exists students (
  id        text primary key check (id ~ '^\d{2,3}[A-D]$'),
  team      text not null,
  name      text not null default '',
  dq        boolean not null default false,
  dq_reason text not null default ''
);

-- -----------------------------------------------------------------------------
-- Results.
-- -----------------------------------------------------------------------------
create table if not exists sheets (
  id         text primary key check (id ~ '^\d{2,3}[A-D]$'),
  team       text not null,
  answers    text[] not null default '{}',
  tiebreaker text not null default '',   -- the student's estimate, as written
  entered_by text not null default '',
  updated_at timestamptz not null default now()
);
alter table sheets add column if not exists tiebreaker text not null default '';

create table if not exists guts_sets (
  team       text     not null check (team ~ '^\d{2,3}$'),
  set_no     smallint not null check (set_no >= 1),
  answers    text[]   not null default '{}',
  entered_by text     not null default '',
  updated_at timestamptz not null default now(),
  primary key (team, set_no)
);

create table if not exists mystery_events (
  id         bigint generated always as identity primary key,
  kind       text not null,
  team       text,              -- the team that solved (rescue, sabotage, wrong)
  target     text,              -- the team hit by a sabotage
  problem    smallint,
  answer     text,
  amount     numeric,           -- staff events: points (supply, salvage) or multiplier (double)
  duration_s numeric,           -- staff events: how long calm, double and quiet last
  elapsed_s  numeric(8, 2) not null,  -- round-clock second, stamped by the server
  entered_by text not null default '',
  by_id      uuid,
  created_at timestamptz not null default now(),
  undone     boolean not null default false,
  undone_by  text not null default ''
);
alter table mystery_events add column if not exists by_id uuid;
alter table mystery_events add column if not exists amount numeric;
alter table mystery_events add column if not exists duration_s numeric;
-- Staff events are fair to every team: supply, salvage, calm, double, quiet.
-- 'nuke' stays valid so an older log still reads.
alter table mystery_events drop constraint if exists mystery_events_kind_check;
alter table mystery_events add constraint mystery_events_kind_check
  check (kind in ('rescue', 'sabotage', 'wrong', 'supply', 'salvage', 'calm', 'double', 'quiet', 'nuke'));

-- -----------------------------------------------------------------------------
-- Coordination: sheet locks and who is signed in.
-- -----------------------------------------------------------------------------
create table if not exists claims (
  scope      text not null,   -- 'ind' | 'guts'
  ref        text not null,   -- '07A' | '07:3'
  client_id  text not null,
  holder     text not null,
  holder_id  uuid,
  claimed_at timestamptz not null default now(),
  primary key (scope, ref)
);
alter table claims add column if not exists holder_id uuid;

-- -----------------------------------------------------------------------------
-- Accounts. Everyone signs in as themselves: the sign-in account lives in
-- Supabase Auth (email <login>@sfmo.local), and this table says who they are
-- and what they may do. Only admins change it, through the functions below.
--   admin      the answer key, roster, settings, clocks, accounts, NUKE/salvage
--   grader     entering papers, guts sets and Mystery Dive actions
--   volunteer  the same as grader (parent volunteers, listed separately)
-- -----------------------------------------------------------------------------
create table if not exists staff (
  id         uuid primary key,
  login      text not null unique check (login ~ '^[a-z0-9]+(\.[a-z0-9]+)*$'),
  name       text not null,
  role       text not null default 'grader' check (role in ('admin', 'grader', 'volunteer')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- Who is signed in right now (the admin's Accounts page shows it).
drop table if exists public.graders;
create table if not exists presence (
  id        uuid primary key,
  last_seen timestamptz not null default now()
);

-- updated_at on every write
create or replace function touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['settings', 'clocks', 'answer_key', 'sheets', 'guts_sets'] loop
    execute format('drop trigger if exists %I_touch on %I', t, t);
    execute format('create trigger %I_touch before update on %I for each row execute function touch_updated_at()', t, t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Who is who. Only an active row in `staff` counts: an account anybody else
-- creates (if sign-up were left on) is signed in but sees nothing.
-- -----------------------------------------------------------------------------
drop function if exists public.jwt_email();

create or replace function jwt_uid() returns uuid
language sql stable as $$
  select case when s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then s::uuid end
    from (select nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub' as s) x
$$;

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from staff where id = jwt_uid() and active)
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from staff where id = jwt_uid() and active and role = 'admin')
$$;

create or replace function my_name() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select name from staff where id = jwt_uid() and active
$$;

-- Sheets and guts sets record who entered them from the account, not from
-- anything the browser says.
create or replace function stamp_entered_by() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.entered_by := coalesce(my_name(), new.entered_by, '');
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['sheets', 'guts_sets'] loop
    execute format('drop trigger if exists %I_stamp on %I', t, t);
    execute format('create trigger %I_stamp before insert or update on %I for each row execute function stamp_entered_by()', t, t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Answer matching: the same rules as normAnswer() in assets/scoring.js.
-- tests/db.mjs checks the two agree case by case.
-- -----------------------------------------------------------------------------
create or replace function norm_answer(raw text) returns text
language plpgsql immutable as $$
declare
  s text := lower(coalesce(raw, ''));
  neg boolean;
  ip text;
  fp text;
  outp text;
begin
  s := regexp_replace(s, '[\s$]+', '', 'g');
  s := translate(s, U&'\2212\2013\2014', '---');
  s := regexp_replace(s, '^\+', '');
  if s ~ '^-?\d+$' then
    neg := left(s, 1) = '-';
    ip := regexp_replace(regexp_replace(s, '^-', ''), '^0+(?=\d)', '');
    if ip = '0' then return '0'; end if;
    return case when neg then '-' else '' end || ip;
  end if;
  if s ~ '^-?\d*\.\d+$' then
    neg := left(s, 1) = '-';
    s := regexp_replace(s, '^-', '');
    ip := regexp_replace(split_part(s, '.', 1), '^0+(?=\d)', '');
    if ip = '' then ip := '0'; end if;
    fp := regexp_replace(split_part(s, '.', 2), '0+$', '');
    outp := case when fp = '' then ip else ip || '.' || fp end;
    if outp = '0' then return '0'; end if;
    return case when neg then '-' else '' end || outp;
  end if;
  return s;
end $$;

create or replace function answer_right(given text, key text) returns boolean
language sql immutable as $$
  select norm_answer(given) <> ''
     and key is not null
     and norm_answer(given) = any (
           select norm_answer(k) from unnest(string_to_array(key, '|')) k where norm_answer(k) <> '')
$$;

create or replace function clock_elapsed(c clocks, at timestamptz default now()) returns numeric
language sql stable as $$
  select least(c.duration_s::numeric, greatest(0,
    c.elapsed_before + case when c.running and c.started_at is not null
                            then extract(epoch from (at - c.started_at)) else 0 end))
$$;

-- -----------------------------------------------------------------------------
-- Clock control (admins).
--   start | pause | reset | add (seconds, may be negative) | length (seconds)
-- -----------------------------------------------------------------------------
create or replace function clock_action(p_round text, p_action text, p_value numeric default 0)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c clocks;
  e numeric;
begin
  if not is_admin() then raise exception 'Only an admin can run the clock.' using errcode = '42501'; end if;
  select * into c from clocks where round = p_round for update;
  if not found then raise exception 'No clock called %', p_round; end if;
  e := clock_elapsed(c);
  if p_action = 'start' then
    if e < c.duration_s and not c.running then
      update clocks set running = true, started_at = now(), elapsed_before = e where round = p_round;
    end if;
  elsif p_action = 'pause' then
    update clocks set running = false, started_at = null, elapsed_before = e where round = p_round;
  elsif p_action = 'reset' then
    update clocks set running = false, started_at = null, elapsed_before = 0 where round = p_round;
    if p_round = 'guts' then
      update settings set freeze_mode = 'auto', guts_snapshot = null, guts_frozen_at = null where id = 1;
    end if;
  elsif p_action = 'add' then
    update clocks set duration_s = greatest(ceil(e)::int, duration_s + p_value::int) where round = p_round;
  elsif p_action = 'length' then
    update clocks set duration_s = greatest(ceil(e)::int, greatest(60, p_value::int)) where round = p_round;
  else
    raise exception 'Unknown clock action %', p_action;
  end if;
  select * into c from clocks where round = p_round;
  return jsonb_build_object('now', now(), 'clock', to_jsonb(c));
end $$;

-- -----------------------------------------------------------------------------
-- Sheet locks. Returns null when you hold it, otherwise the holder's name.
-- One statement, so twenty people opening the same sheet at once get exactly
-- one winner.
-- -----------------------------------------------------------------------------
drop function if exists public.claim_sheet(text, text, text, text, int);
create or replace function claim_sheet(p_scope text, p_ref text, p_client text, p_ttl int default 120)
returns text language plpgsql security invoker as $$
declare
  got text;
  who text;
begin
  insert into claims (scope, ref, client_id, holder, holder_id, claimed_at)
  values (p_scope, p_ref, p_client, coalesce(my_name(), 'someone'), jwt_uid(), now())
  on conflict (scope, ref) do update
     set client_id = excluded.client_id, holder = excluded.holder, holder_id = excluded.holder_id, claimed_at = now()
   where claims.client_id = excluded.client_id
      or claims.claimed_at < now() - make_interval(secs => p_ttl)
  returning client_id into got;
  if got is not null then return null; end if;
  select holder into who from claims where scope = p_scope and ref = p_ref;
  return coalesce(who, 'someone');
end $$;

create or replace function release_sheet(p_scope text, p_ref text, p_client text)
returns void language sql security invoker as $$
  delete from claims where scope = p_scope and ref = p_ref and client_id = p_client
$$;

-- -----------------------------------------------------------------------------
-- Mystery Dive actions. The only way in: it stamps the round clock, re-checks
-- the answer against the key, and refuses a problem the team already cashed in.
--   rescue / sabotage / wrong: any staff;  nuke / salvage: admins.
-- -----------------------------------------------------------------------------
drop function if exists public.mystery_act(text, text, text, int, text, text);
drop function if exists public.mystery_act(text, text, text, int, text);
create or replace function mystery_act(
  p_kind text, p_team text, p_target text, p_problem int, p_answer text,
  p_amount numeric default null, p_duration numeric default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c clocks;
  s settings;
  k text;
  e numeric;
  quiet_left numeric;
  ev mystery_events;
  amt numeric := p_amount;
  dur numeric := p_duration;
  staff_kind boolean := p_kind in ('supply', 'salvage', 'calm', 'double', 'quiet', 'nuke');
begin
  if not is_staff() then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if p_kind not in ('rescue', 'sabotage', 'wrong', 'supply', 'salvage', 'calm', 'double', 'quiet', 'nuke') then
    raise exception 'Unknown action %', p_kind;
  end if;
  if staff_kind and not is_admin() then
    raise exception 'Only an admin can start a staff event.' using errcode = '42501';
  end if;
  select * into s from settings where id = 1;
  select * into c from clocks where round = 'mystery';
  e := round(clock_elapsed(c), 2);

  if p_kind in ('rescue', 'sabotage', 'wrong') then
    if not exists (select 1 from teams where team = p_team) then
      raise exception 'Team % is not on the team list.', p_team using errcode = 'P0001';
    end if;
    if p_problem is null or p_problem < 1 or p_problem > s.md_problems then
      raise exception 'Problem must be 1 to %.', s.md_problems using errcode = 'P0001';
    end if;
    -- One action per team at a time, so two proctors cannot cash in the same
    -- problem for the same team in the same instant.
    -- (Lock names are shared by the whole database, hence the prefix.)
    perform pg_advisory_xact_lock(hashtext('sfmo-grading:mystery:' || p_team));
    select answer into k from answer_key where round = 'mystery' and problem = p_problem;
    if p_kind <> 'wrong' then
      if not answer_right(p_answer, k) then
        raise exception 'That answer does not match the key for problem %.', p_problem using errcode = 'P0001';
      end if;
      if exists (select 1 from mystery_events
                  where team = p_team and problem = p_problem and kind in ('rescue', 'sabotage') and not undone) then
        raise exception 'Team % already used problem %.', p_team, p_problem using errcode = 'P0001';
      end if;
    end if;
  end if;

  if p_kind = 'sabotage' then
    if not exists (select 1 from teams where team = p_target) then
      raise exception 'Team % is not on the team list.', p_target using errcode = 'P0001';
    end if;
    if p_target = p_team then
      raise exception 'A team cannot sabotage itself.' using errcode = 'P0001';
    end if;
    select max(elapsed_s + duration_s) - e into quiet_left from mystery_events
     where kind = 'quiet' and not undone and elapsed_s <= e and e < elapsed_s + duration_s;
    if quiet_left is not null then
      raise exception 'Quiet running: sabotage is off for another % seconds.', ceil(quiet_left) using errcode = 'P0001';
    end if;
  end if;

  if p_kind = 'nuke' and not exists (select 1 from teams where team = p_target) then
    raise exception 'Team % is not on the team list.', p_target using errcode = 'P0001';
  end if;
  if p_kind = 'salvage' and p_target is not null and not exists (select 1 from teams where team = p_target) then
    raise exception 'Team % is not on the team list.', p_target using errcode = 'P0001';
  end if;

  -- Staff event sizes, with sensible bounds.
  if p_kind = 'supply' then
    amt := coalesce(amt, 15);
    if amt <= 0 or amt > 1000 then raise exception 'A supply drop is 1 to 1000 points.' using errcode = 'P0001'; end if;
  elsif p_kind = 'salvage' then
    amt := coalesce(amt, s.md_salvage);
    if amt <= 0 or amt > 100000 then raise exception 'Salvage sets a score above 0.' using errcode = 'P0001'; end if;
  elsif p_kind = 'double' then
    amt := coalesce(amt, 2);
    if amt < 1 or amt > 5 then raise exception 'Rescues can be worth 1 to 5 times as much.' using errcode = 'P0001'; end if;
  else
    amt := null;
  end if;
  if p_kind in ('calm', 'double', 'quiet') then
    dur := coalesce(dur, case p_kind when 'double' then 180 else 120 end);
    if dur < 10 or dur > 1800 then raise exception 'Staff events last 10 seconds to 30 minutes.' using errcode = 'P0001'; end if;
  else
    dur := null;
  end if;

  insert into mystery_events (kind, team, target, problem, answer, amount, duration_s, elapsed_s, entered_by, by_id)
  values (p_kind,
          case when staff_kind then null else p_team end,
          case when p_kind in ('sabotage', 'nuke', 'salvage') then p_target else null end,
          case when staff_kind then null else p_problem end,
          case when staff_kind then null else left(p_answer, 100) end,
          amt, dur, e, my_name(), jwt_uid())
  returning * into ev;
  return to_jsonb(ev);
end $$;

-- Undo (or redo) an action. Staff may undo their own within 10 minutes;
-- admins may undo or restore anything.
drop function if exists public.mystery_undo(bigint, boolean, text);
create or replace function mystery_undo(p_id bigint, p_undone boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare ev mystery_events;
begin
  if not is_staff() then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into ev from mystery_events where id = p_id for update;
  if not found then raise exception 'No such action.'; end if;
  if not is_admin() then
    if not p_undone then raise exception 'Only an admin can restore an action.' using errcode = '42501'; end if;
    if ev.by_id is distinct from jwt_uid() or ev.created_at < now() - interval '10 minutes' then
      raise exception 'Ask an admin to undo this one.' using errcode = '42501';
    end if;
  end if;
  if p_undone = false and ev.kind in ('rescue', 'sabotage') and exists (
       select 1 from mystery_events where id <> p_id and team = ev.team and problem = ev.problem
          and kind in ('rescue', 'sabotage') and not undone) then
    raise exception 'Team % has since used problem % again.', ev.team, ev.problem using errcode = 'P0001';
  end if;
  update mystery_events set undone = p_undone, undone_by = my_name()
   where id = p_id returning * into ev;
  return to_jsonb(ev);
end $$;

-- -----------------------------------------------------------------------------
-- Accounts (admins). The browser makes up each password and shows it to the
-- admin once; here it is only ever hashed. Admins cannot lock themselves out:
-- there is always at least one active admin, and nobody demotes, disables or
-- deletes their own account.
-- -----------------------------------------------------------------------------
-- Sign-ins are shared with the online site, so these functions only ever touch
-- one that is this site's own: the person is in staff and the address matches.
-- Null for anything else.
create or replace function grading_login(p_id uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select u.id from staff s join auth.users u on u.id = s.id and u.email = s.login || '@sfmo.local' where s.id = p_id
$$;

create or replace function staff_create(p_name text, p_login text, p_role text, p_password text)
returns uuid language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  uid uuid := gen_random_uuid();
  em text := p_login || '@sfmo.local';
begin
  if not is_admin() then raise exception 'Only an admin can add accounts.' using errcode = '42501'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Give the person a name.' using errcode = 'P0001'; end if;
  if p_login !~ '^[a-z0-9]+(\.[a-z0-9]+)*$' then raise exception 'That name cannot be used to sign in.' using errcode = 'P0001'; end if;
  if length(p_password) < 10 then raise exception 'Passwords need at least 10 characters.' using errcode = 'P0001'; end if;
  if exists (select 1 from staff where login = p_login) or exists (select 1 from auth.users where email = em) then
    raise exception 'There is already an account for %.', btrim(p_name) using errcode = 'P0001';
  end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
    crypt(p_password, gen_salt('bf', 10)), now(),
    '{"provider":"email","providers":["email"]}', jsonb_build_object('name', btrim(p_name)), now(), now(),
    '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
    jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());
  insert into staff (id, login, name, role) values (uid, p_login, btrim(p_name), p_role);
  return uid;
end $$;

create or replace function staff_update(p_id uuid, p_name text, p_login text, p_role text, p_active boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cur staff;
  em text := p_login || '@sfmo.local';
begin
  if not is_admin() then raise exception 'Only an admin can change accounts.' using errcode = '42501'; end if;
  select * into cur from staff where id = p_id for update;
  if not found then raise exception 'No such account.'; end if;
  if grading_login(p_id) is null then raise exception 'That is not a grading sign-in.' using errcode = 'P0001'; end if;
  if p_id = jwt_uid() and (p_role <> 'admin' or not p_active) then
    raise exception 'You cannot demote or turn off your own account.' using errcode = 'P0001';
  end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Give the person a name.' using errcode = 'P0001'; end if;
  if p_login !~ '^[a-z0-9]+(\.[a-z0-9]+)*$' then raise exception 'That name cannot be used to sign in.' using errcode = 'P0001'; end if;
  if p_login <> cur.login then
    if exists (select 1 from staff where login = p_login) or exists (select 1 from auth.users where email = em) then
      raise exception 'There is already an account for %.', btrim(p_name) using errcode = 'P0001';
    end if;
    update auth.users set email = em, updated_at = now() where id = p_id;
    update auth.identities set identity_data = identity_data || jsonb_build_object('email', em)
     where user_id = p_id and provider = 'email';
  end if;
  update staff set name = btrim(p_name), login = p_login, role = p_role, active = p_active where id = p_id;
  if not p_active then
    delete from auth.sessions where user_id = p_id;
  end if;
end $$;

create or replace function staff_set_password(p_id uuid, p_password text)
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not is_admin() then raise exception 'Only an admin can reset passwords.' using errcode = '42501'; end if;
  if length(p_password) < 10 then raise exception 'Passwords need at least 10 characters.' using errcode = 'P0001'; end if;
  if not exists (select 1 from staff where id = p_id) then raise exception 'No such account.'; end if;
  if grading_login(p_id) is null then raise exception 'That is not a grading sign-in.' using errcode = 'P0001'; end if;
  update auth.users set encrypted_password = crypt(p_password, gen_salt('bf', 10)), updated_at = now() where id = p_id;
  -- Signs the person out everywhere; the new password is the way back in.
  if p_id <> jwt_uid() then delete from auth.sessions where user_id = p_id; end if;
end $$;

create or replace function staff_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sign_in uuid := grading_login(p_id);
begin
  if not is_admin() then raise exception 'Only an admin can remove accounts.' using errcode = '42501'; end if;
  if p_id = jwt_uid() then raise exception 'You cannot remove your own account.' using errcode = 'P0001'; end if;
  if not exists (select 1 from staff where id = p_id) then raise exception 'No such account.'; end if;
  -- Everything they entered stays, with their name on it.
  delete from staff where id = p_id;
  delete from presence where id = p_id;
  delete from claims where holder_id = p_id;
  delete from auth.users where id = sign_in;
end $$;

-- -----------------------------------------------------------------------------
-- Public boards. No sign-in; they return team numbers, names and scores only,
-- never an answer or the key.
-- -----------------------------------------------------------------------------
create or replace function guts_live_rows() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (select * from settings where id = 1),
  per_set as (
    select g.team, g.set_no,
           coalesce((select s.guts_points[g.set_no] from s), 0) as pts,
           (select count(*) from generate_series(1, (select guts_per_set from s)) i
             where answer_right(g.answers[i],
                     (select answer from answer_key
                       where round = 'guts'
                         and problem = (g.set_no - 1) * (select guts_per_set from s) + i))) as correct
      from guts_sets g
     where g.set_no <= (select guts_sets from s)
  ),
  agg as (
    select team, sum(pts * correct) as score, sum(correct)::int as solved,
           sum(1 << (set_no - 1))::int as mask
      from per_set group by team
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'team', t.team, 'name', t.name,
           'score', coalesce(a.score, 0), 'solved', coalesce(a.solved, 0), 'mask', coalesce(a.mask, 0))
         order by t.team), '[]'::jsonb)
    from teams t left join agg a on a.team = t.team
   where not t.dq
$$;

create or replace function guts_board() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  s settings;
  c clocks;
  e numeric;
  should boolean;
begin
  select * into s from settings where id = 1;
  select * into c from clocks where round = 'guts';
  e := clock_elapsed(c);
  should := s.freeze_mode = 'frozen'
         or (s.freeze_mode = 'auto' and e > 0 and c.duration_s - e <= s.freeze_minutes * 60);
  if should and s.guts_snapshot is null then
    perform pg_advisory_xact_lock(hashtext('sfmo-grading:guts_board'));
    select * into s from settings where id = 1;
    if s.guts_snapshot is null then
      update settings set guts_snapshot = guts_live_rows(), guts_frozen_at = now() where id = 1
      returning * into s;
    end if;
  elsif not should and s.guts_snapshot is not null then
    update settings set guts_snapshot = null, guts_frozen_at = null where id = 1 returning * into s;
  end if;
  return jsonb_build_object(
    'now', now(),
    'contest', s.contest_name,
    'clock', jsonb_build_object('duration_s', c.duration_s, 'running', c.running,
                                'started_at', c.started_at, 'elapsed_before', c.elapsed_before),
    'sets', s.guts_sets,
    'frozen', should,
    'frozen_at', s.guts_frozen_at,
    'rows', case when should then s.guts_snapshot else guts_live_rows() end);
end $$;

create or replace function mystery_board() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'now', now(),
    'contest', s.contest_name,
    'clock', (select jsonb_build_object('duration_s', duration_s, 'running', running,
                                        'started_at', started_at, 'elapsed_before', elapsed_before)
                from clocks where round = 'mystery'),
    'settings', jsonb_build_object('md_start', s.md_start, 'md_decay', s.md_decay, 'md_rescue', s.md_rescue,
                                   'md_sabotage', s.md_sabotage, 'md_nuke', s.md_nuke, 'md_salvage', s.md_salvage),
    'teams', coalesce((select jsonb_agg(jsonb_build_array(team, name) order by team) from teams where not dq), '[]'),
    -- [id, kind, team, target, elapsed_s, problem, amount, duration_s];
    -- wrong answers are not shown
    'events', coalesce((select jsonb_agg(jsonb_build_array(id, kind, team, target, elapsed_s, problem, amount, duration_s) order by id)
                          from mystery_events where not undone and kind <> 'wrong'), '[]'))
  from settings s where s.id = 1
$$;

-- -----------------------------------------------------------------------------
-- Clearing a rehearsal (admins). Keeps the key, settings, teams and students.
-- -----------------------------------------------------------------------------
create or replace function clear_results() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'Only an admin can clear results.' using errcode = '42501'; end if;
  delete from sheets where true;
  delete from guts_sets where true;
  delete from mystery_events where true;
  delete from claims where true;
  update clocks set running = false, started_at = null, elapsed_before = 0 where true;
  update settings set freeze_mode = 'auto', guts_snapshot = null, guts_frozen_at = null where id = 1;
end $$;

-- -----------------------------------------------------------------------------
-- Permissions.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['settings', 'clocks', 'answer_key', 'teams', 'students',
                           'sheets', 'guts_sets', 'mystery_events', 'claims', 'staff', 'presence'] loop
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table %I to authenticated', t);
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists staff_read on %I', t);
    execute format('drop policy if exists staff_write on %I', t);
    execute format('drop policy if exists admin_write on %I', t);
    execute format('create policy staff_read on %I for select to authenticated using (is_staff())', t);
  end loop;
  -- What graders write.
  foreach t in array array['sheets', 'guts_sets', 'claims'] loop
    execute format('create policy staff_write on %I for all to authenticated using (is_staff()) with check (is_staff())', t);
  end loop;
  -- Each person writes only their own "still here".
  drop policy if exists own_presence on presence;
  create policy own_presence on presence for all to authenticated
    using (is_staff() and id = jwt_uid()) with check (is_staff() and id = jwt_uid());
  -- What only admins write. (Clocks and Mystery Dive go through functions.)
  foreach t in array array['settings', 'answer_key', 'teams', 'students'] loop
    execute format('create policy admin_write on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

-- Mystery Dive actions, the clocks and accounts are written only by the
-- functions above.
revoke insert, update, delete on table mystery_events, clocks, staff from authenticated;
grant usage on sequence mystery_events_id_seq to authenticated;

do $$
declare fn text;
begin
  foreach fn in array array[
    'jwt_uid()', 'is_admin()', 'is_staff()', 'my_name()', 'clock_action(text, text, numeric)',
    'claim_sheet(text, text, text, int)', 'release_sheet(text, text, text)',
    'mystery_act(text, text, text, int, text, numeric, numeric)', 'mystery_undo(bigint, boolean)',
    'clear_results()', 'clock_elapsed(clocks, timestamptz)',
    'staff_create(text, text, text, text)', 'staff_update(uuid, text, text, text, boolean)',
    'staff_set_password(uuid, text)', 'staff_delete(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
  -- Only the board function and the triggers call these.
  revoke all on function guts_live_rows() from public, anon, authenticated;
  revoke all on function stamp_entered_by() from public, anon, authenticated;
  revoke all on function grading_login(uuid) from public, anon, authenticated;
  -- Pin every helper's search path (Supabase security advisor, lint 0011).
  foreach fn in array array[
    'touch_updated_at()', 'jwt_uid()', 'norm_answer(text)', 'answer_right(text, text)',
    'clock_elapsed(clocks, timestamptz)', 'claim_sheet(text, text, text, int)',
    'release_sheet(text, text, text)'
  ] loop
    execute format('alter function %s set search_path = public, pg_temp', fn);
  end loop;
  foreach fn in array array['guts_board()', 'mystery_board()'] loop
    execute format('revoke all on function %s from public', fn);
    execute format('grant execute on function %s to anon, authenticated', fn);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Realtime: every open portal hears changes to these. Locks and presence are
-- left out on purpose; they are read on demand, which keeps the room well
-- inside the free tier's 100 messages a second.
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['settings', 'clocks', 'answer_key', 'teams', 'students',
                           'sheets', 'guts_sets', 'mystery_events', 'staff'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table %I', t);
    end if;
  end loop;
end $$;

-- Blank answer key rows, so admins edit rather than insert.
insert into answer_key (round, problem)
select 'individual', g from generate_series(1, 20) g on conflict do nothing;
insert into answer_key (round, problem)
select 'guts', g from generate_series(1, 24) g on conflict do nothing;
insert into answer_key (round, problem)
select 'mystery', g from generate_series(1, 15) g on conflict do nothing;
insert into answer_key (round, problem) values ('tiebreaker', 1) on conflict do nothing;
