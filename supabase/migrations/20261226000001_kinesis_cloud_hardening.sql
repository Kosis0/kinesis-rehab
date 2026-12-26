-- KINESIS Cloud Hardening Migration
-- Adds least-privilege revokes, soft-delete tombstones, profile versioning,
-- finite numeric/JSONB/TEXT CHECK constraints, consistent timestamps, and
-- per-user daily Cloud TTS character quota accounting.

-- 1. Defense-in-depth revokes (public + anon) and scoped sequence grant
revoke all on public.user_profiles from public, anon;
revoke all on public.workout_sessions from public, anon;
revoke all on public.daily_check_ins from public, anon;
revoke all on public.prom_records from public, anon;
revoke all on all sequences in schema public from public, anon, authenticated;
grant usage on all sequences in schema public to authenticated;

-- 2. Drop redundant index (already covered by UNIQUE (user_id, date_iso))
drop index if exists public.daily_check_ins_user_date_idx;

-- 3. Consistent timestamps, optimistic version, and soft-delete tombstones
alter table public.user_profiles
  add column if not exists version bigint not null default 1 check (version >= 1);

alter table public.workout_sessions
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists deleted_at timestamptz;

drop trigger if exists trg_workout_sessions_updated_at on public.workout_sessions;
create trigger trg_workout_sessions_updated_at
before update on public.workout_sessions
for each row execute function public.set_updated_at();

alter table public.daily_check_ins
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists deleted_at timestamptz;

alter table public.prom_records
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists deleted_at timestamptz;

drop trigger if exists trg_prom_records_updated_at on public.prom_records;
create trigger trg_prom_records_updated_at
before update on public.prom_records
for each row execute function public.set_updated_at();

-- 4. String, JSONB, and finite numeric bounds (rejects NaN / Infinity / oversized payloads)
alter table public.user_profiles
  add constraint user_profiles_display_name_len check (char_length(display_name) <= 80),
  add constraint user_profiles_focus_protocol_len check (char_length(focus_protocol_id) <= 80),
  add constraint user_profiles_current_dose_json check (
    jsonb_typeof(current_dose) = 'object' and octet_length(current_dose::text) <= 8192
  ),
  add constraint user_profiles_appointment_json check (
    jsonb_typeof(appointment) = 'object' and octet_length(appointment::text) <= 16384
  ),
  add constraint user_profiles_rhythm_json check (
    jsonb_typeof(rhythm) = 'array' and octet_length(rhythm::text) <= 16384
  ),
  add constraint user_profiles_last_adj_json check (
    last_daily_dose_adjustment is null
    or (jsonb_typeof(last_daily_dose_adjustment) = 'object' and octet_length(last_daily_dose_adjustment::text) <= 4096)
  ),
  add constraint user_profiles_app_prefs_json check (
    jsonb_typeof(app_preferences) = 'object' and octet_length(app_preferences::text) <= 8192
  );

alter table public.workout_sessions
  add constraint workout_sessions_client_id_len check (char_length(client_id) between 1 and 120),
  add constraint workout_sessions_protocol_id_len check (char_length(protocol_id) between 1 and 80),
  add constraint workout_sessions_protocol_name_len check (char_length(protocol_name) <= 120),
  add constraint workout_sessions_mean_rom_finite check (
    mean_rom_deg >= 0 and mean_rom_deg <= 360 and mean_rom_deg = mean_rom_deg
  ),
  add constraint workout_sessions_peak_rom_finite check (
    peak_rom_deg >= 0 and peak_rom_deg <= 360 and peak_rom_deg = peak_rom_deg
  ),
  add constraint workout_sessions_mean_conf_finite check (
    mean_confidence is null or (mean_confidence >= 0 and mean_confidence <= 1 and mean_confidence = mean_confidence)
  ),
  add constraint workout_sessions_mean_lsi_finite check (
    mean_lsi_pct is null or (mean_lsi_pct >= 0 and mean_lsi_pct <= 250 and mean_lsi_pct = mean_lsi_pct)
  ),
  add constraint workout_sessions_mean_ldlj_finite check (
    mean_ldlj is null or (mean_ldlj >= -100 and mean_ldlj <= 0 and mean_ldlj = mean_ldlj)
  ),
  add constraint workout_sessions_est_err_finite check (
    estimated_error_deg is null or (estimated_error_deg >= 0 and estimated_error_deg <= 90 and estimated_error_deg = estimated_error_deg)
  );

alter table public.daily_check_ins
  add constraint daily_check_ins_note_len check (char_length(note) <= 2000);

alter table public.prom_records
  add constraint prom_records_client_id_len check (char_length(client_id) between 1 and 120),
  add constraint prom_records_summary_len check (char_length(summary) <= 500),
  add constraint prom_records_score_finite check (
    score >= 0 and score <= 100 and score = score
  );

-- 5. Per-user daily Cloud TTS character quota table & atomic RPC
create table if not exists public.tts_usage_daily (
  user_id uuid not null references auth.users (id) on delete cascade,
  day_utc date not null default (now() at time zone 'utc')::date,
  chars_used integer not null default 0 check (chars_used >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day_utc)
);

drop trigger if exists trg_tts_usage_daily_updated_at on public.tts_usage_daily;
create trigger trg_tts_usage_daily_updated_at
before update on public.tts_usage_daily
for each row execute function public.set_updated_at();

revoke all on public.tts_usage_daily from public, anon;
grant select, insert, update on public.tts_usage_daily to authenticated;

alter table public.tts_usage_daily enable row level security;

create policy tts_usage_daily_select_own on public.tts_usage_daily
  for select to authenticated
  using ((select auth.uid()) = user_id);
create policy tts_usage_daily_insert_own on public.tts_usage_daily
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy tts_usage_daily_update_own on public.tts_usage_daily
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create or replace function public.consume_tts_quota(
  p_chars integer,
  p_daily_limit integer default 25000
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_today date := (now() at time zone 'utc')::date;
  v_used integer;
begin
  if v_uid is null then
    return false;
  end if;
  if p_chars is null or p_chars <= 0 or p_chars > 400 then
    return false;
  end if;
  if p_daily_limit is null or p_daily_limit <= 0 or p_daily_limit > 100000 then
    return false;
  end if;

  insert into public.tts_usage_daily (user_id, day_utc, chars_used)
  values (v_uid, v_today, p_chars)
  on conflict (user_id, day_utc) do update
    set chars_used = public.tts_usage_daily.chars_used + excluded.chars_used
    where public.tts_usage_daily.chars_used + excluded.chars_used <= p_daily_limit
  returning chars_used into v_used;

  return v_used is not null;
end;
$$;

revoke all on function public.consume_tts_quota(integer, integer) from public, anon;
grant execute on function public.consume_tts_quota(integer, integer) to authenticated;
