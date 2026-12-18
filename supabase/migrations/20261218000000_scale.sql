-- 0.5.0-beta.6: ready for many more players.
--  - steam_days: Steam calls of the WHOLE server per day, so the server can stop before
--    Steam's limit for its key (100,000 a day) and new sign-ins can wait on very busy days.
--  - use_steam(): counts calls for a player AND the server in one step.
--  - The steam function now takes up to 25 Steam calls per request and is counted in
--    fn_calls like the others, so "server calls this month" = fn_calls only (api_usage
--    still counts Steam calls, for the Steam meter and the per-player limit).

create table public.steam_days (
  day   date primary key default current_date,
  calls integer not null default 0
);
alter table public.steam_days enable row level security;
grant select, insert, update, delete on public.steam_days to service_role;
revoke all on public.steam_days from anon, authenticated;

insert into public.steam_days (day, calls)
select day, sum(calls) from public.api_usage group by day
on conflict (day) do nothing;

-- Counts p_calls Steam calls for a player and for the whole server.
-- Answers { used: calls by this player today (-1 = blocked), total: calls by everyone today }.
create function public.use_steam(p_steam_id text, p_calls integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_used integer;
  v_total integer;
begin
  v_used := bump_usage(p_steam_id, p_calls);
  if v_used < 0 then
    return jsonb_build_object('used', v_used, 'total', 0);
  end if;
  insert into steam_days (day, calls) values (current_date, p_calls)
  on conflict (day) do update set calls = steam_days.calls + excluded.calls
  returning calls into v_total;
  return jsonb_build_object('used', v_used, 'total', v_total);
end;
$$;

-- Steam calls of the whole server today (for the sign-in check).
create function public.steam_today()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select calls from steam_days where day = current_date), 0);
$$;

revoke all on function public.use_steam(text, integer), public.steam_today() from public, anon, authenticated;
grant execute on function public.use_steam(text, integer), public.steam_today() to service_role;

-- Overview: server calls = fn_calls (the steam function is in it now). Days before the steam
-- function was counted there still use api_usage (one call = one request back then).
create or replace function public.admin_overview()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'players', (select count(*) from players),
    'activeToday', (select count(*) from player_days where day = current_date),
    'activeWeek', (select count(distinct steam_id) from player_days where day > current_date - 7),
    'activeMonth', (select count(distinct steam_id) from player_days where day > current_date - 30),
    'newWeek', (select count(*) from players where created_at > now() - interval '7 days'),
    'newMonth', (select count(*) from players where created_at > now() - interval '30 days'),
    'beta', (select count(*) from players where channel = 'beta' and last_seen > now() - interval '30 days'),
    'testers', (select count(*) from players where role = 'tester'),
    'admins', (select count(*) from players where role in ('admin', 'creator')),
    'blocked', (select count(*) from players where blocked),
    'days', (select jsonb_agg(jsonb_build_object('day', d.day,
        'active', (select count(*) from player_days pd where pd.day = d.day),
        'new', (select count(*) from players p where p.created_at >= d.day and p.created_at < d.day + 1)) order by d.day)
      from (select generate_series((current_date - 29)::timestamp, current_date::timestamp, interval '1 day')::date as day) d),
    'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'players', v.n) order by v.n desc), '[]'::jsonb)
      from (select app_version as version, count(*) as n from players
            where last_seen > now() - interval '30 days' group by app_version) v),
    'usage', jsonb_build_object(
      'steamToday', (select coalesce(sum(calls), 0) from api_usage where day = current_date),
      'steamMonth', (select coalesce(sum(calls), 0) from api_usage where day >= date_trunc('month', current_date)::date),
      'functionsMonth', (select coalesce(sum(calls), 0) from fn_calls where day >= date_trunc('month', current_date)::date)
        + (select coalesce(sum(calls), 0) from api_usage where day >= date_trunc('month', current_date)::date
             and day < coalesce((select min(day) from fn_calls where fn = 'steam'), current_date + 1)),
      'databaseBytes', pg_database_size(current_database()),
      'shotsBytes', (select coalesce(sum(octet_length(data)), 0) from ticket_shots)),
    'attention', jsonb_build_object(
      'newTickets', (select count(*) from tickets where admin_seen is null or user_at > admin_seen),
      'openTickets', (select count(*) from tickets where status in ('new', 'working')),
      'newErrors', (select count(distinct message) from error_reports
        where created_at > coalesce((select seen_at from admin_marks where key = 'errors_seen'), '-infinity'::timestamptz)),
      'errorsWeek', (select count(*) from error_reports where created_at > now() - interval '7 days')));
$$;
