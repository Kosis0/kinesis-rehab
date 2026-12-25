-- KINESIS Cloud Accounts & Sync Schema
-- Strictly stores structured progress, plans, check-ins, and PROM records only.
-- Camera video frames and pose/hand landmarks stay 100% on-device.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'My Profile',
  care_mode text not null default 'self_guided' check (care_mode in ('self_guided', 'between_visits')),
  focus_protocol_id text not null default 'ortho_shoulder_abduction',
  preferred_posture text not null default 'auto' check (preferred_posture in ('auto', 'standing', 'seated_desk')),
  onboarding_completed boolean not null default false,
  current_dose jsonb not null default '{}'::jsonb,
  appointment jsonb not null default '{}'::jsonb,
  rhythm jsonb not null default '[]'::jsonb,
  last_daily_dose_adjustment jsonb,
  app_preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_user_profiles_updated_at on public.user_profiles;
create trigger trg_user_profiles_updated_at
before update on public.user_profiles
for each row execute function public.set_updated_at();

create table if not exists public.workout_sessions (
  id bigint generated always as identity primary key,
  client_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  date_iso date not null,
  protocol_id text not null,
  protocol_name text not null,
  mean_rom_deg real not null default 0,
  peak_rom_deg real not null default 0,
  rep_count integer not null check (rep_count >= 0),
  mean_ldlj real,
  mean_lsi_pct real,
  mean_confidence real,
  estimated_error_deg real,
  post_pain_0_10 smallint not null check (post_pain_0_10 between 0 and 10),
  post_rpe_1_10 smallint not null check (post_rpe_1_10 between 1 and 10),
  zone text not null check (zone in ('green', 'amber', 'red')),
  next_day_flare boolean not null default false,
  resting_pain_trend_rising boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create index if not exists workout_sessions_user_date_idx
  on public.workout_sessions (user_id, date_iso desc);

create table if not exists public.daily_check_ins (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  date_iso date not null,
  pain_0_10 smallint not null check (pain_0_10 between 0 and 10),
  stiffness_or_flare boolean not null default false,
  red_flag_warning boolean not null default false,
  recommendation text not null check (recommendation in ('full_session', 'gentle_pace', 'rest_day', 'seek_care')),
  took_rest_day boolean not null default false,
  note text not null default '',
  updated_at timestamptz not null default now(),
  unique (user_id, date_iso)
);

create index if not exists daily_check_ins_user_date_idx
  on public.daily_check_ins (user_id, date_iso desc);

drop trigger if exists trg_daily_check_ins_updated_at on public.daily_check_ins;
create trigger trg_daily_check_ins_updated_at
before update on public.daily_check_ins
for each row execute function public.set_updated_at();

create table if not exists public.prom_records (
  id bigint generated always as identity primary key,
  client_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('PSFS', 'QuickDASH', 'KOOS-JR', 'NDI')),
  date_iso date not null,
  score real not null,
  summary text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create index if not exists prom_records_user_date_idx
  on public.prom_records (user_id, date_iso desc);

-- Explicit least-privilege grants
revoke all on public.user_profiles from anon;
revoke all on public.workout_sessions from anon;
revoke all on public.daily_check_ins from anon;
revoke all on public.prom_records from anon;

grant select, insert, update, delete on public.user_profiles to authenticated;
grant select, insert, update, delete on public.workout_sessions to authenticated;
grant select, insert, update, delete on public.daily_check_ins to authenticated;
grant select, insert, update, delete on public.prom_records to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Row-Level Security (RLS) with cached InitPlan auth.uid() checks
alter table public.user_profiles enable row level security;
alter table public.workout_sessions enable row level security;
alter table public.daily_check_ins enable row level security;
alter table public.prom_records enable row level security;

-- user_profiles policies
create policy user_profiles_select_own on public.user_profiles
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy user_profiles_insert_own on public.user_profiles
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy user_profiles_update_own on public.user_profiles
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy user_profiles_delete_own on public.user_profiles
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- workout_sessions policies
create policy workout_sessions_select_own on public.workout_sessions
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy workout_sessions_insert_own on public.workout_sessions
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy workout_sessions_update_own on public.workout_sessions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy workout_sessions_delete_own on public.workout_sessions
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- daily_check_ins policies
create policy daily_check_ins_select_own on public.daily_check_ins
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy daily_check_ins_insert_own on public.daily_check_ins
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy daily_check_ins_update_own on public.daily_check_ins
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy daily_check_ins_delete_own on public.daily_check_ins
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- prom_records policies
create policy prom_records_select_own on public.prom_records
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy prom_records_insert_own on public.prom_records
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy prom_records_update_own on public.prom_records
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy prom_records_delete_own on public.prom_records
  for delete to authenticated
  using ((select auth.uid()) = user_id);
