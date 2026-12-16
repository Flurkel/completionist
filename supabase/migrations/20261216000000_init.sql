-- Completionist server: first version.
-- Accounts are Steam accounts (the SteamID is the account). No passwords are stored anywhere.
-- Every table has row level security ON and NO policies: only the server functions
-- (which use the service role) can read or write. The app never talks to the database directly.

-- Everyone who signed in through the app at least once.
create table public.players (
  steam_id   text primary key check (steam_id ~ '^7656119[0-9]{10}$'),
  name       text not null default '',
  avatar     text not null default '',
  -- Not used by the app yet (roles still come from testers.json on GitHub).
  role       text not null default 'player' check (role in ('player', 'tester', 'admin', 'creator')),
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);

-- Steam sign-in answers that were already used, so the same answer can't be used twice.
create table public.login_nonces (
  nonce   text primary key,
  used_at timestamptz not null default now()
);
create index login_nonces_used_at on public.login_nonces (used_at);

-- How many Steam calls each player made through the server per day (to protect the
-- 100,000 calls/day limit of the one Steam key).
create table public.api_usage (
  steam_id text not null references public.players on delete cascade,
  day      date not null default current_date,
  calls    integer not null default 0,
  primary key (steam_id, day)
);

-- How long a game took a player, in minutes. Each player has one row per game and can
-- change it at any time. Empty (null) = not filled in.
create table public.game_times (
  steam_id       text not null references public.players on delete cascade,
  appid          integer not null check (appid > 0),
  main_minutes   integer check (main_minutes between 1 and 600000),   -- story
  extras_minutes integer check (extras_minutes between 1 and 600000), -- story + extras
  full_minutes   integer check (full_minutes between 1 and 600000),   -- 100% achievements
  updated_at     timestamptz not null default now(),
  primary key (steam_id, appid)
);
create index game_times_appid on public.game_times (appid);

-- Time to beat from IGDB, per Steam app id (seconds, like IGDB gives them).
-- A row with igdb_id null means "IGDB doesn't know this game" (asked again after 30 days).
create table public.igdb_times (
  appid      integer primary key,
  igdb_id    integer,
  hastily    integer, -- story only
  normally   integer, -- story + some extras
  completely integer, -- 100%
  votes      integer,
  fetched_at timestamptz not null default now()
);

alter table public.players      enable row level security;
alter table public.login_nonces enable row level security;
alter table public.api_usage    enable row level security;
alter table public.game_times   enable row level security;
alter table public.igdb_times   enable row level security;

-- Counts one more Steam call for a player today and returns today's total.
create function public.bump_usage(p_steam_id text, p_calls integer default 1)
returns integer
language sql
security definer
set search_path = public
as $$
  insert into api_usage (steam_id, day, calls) values (p_steam_id, current_date, p_calls)
  on conflict (steam_id, day) do update set calls = api_usage.calls + excluded.calls
  returning calls;
$$;

-- What players say about these games: the middle value (median, so one silly entry
-- doesn't matter) and how many players filled it in.
create function public.player_times(p_appids integer[])
returns table (
  appid integer,
  main_minutes integer, main_count integer,
  extras_minutes integer, extras_count integer,
  full_minutes integer, full_count integer
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.appid,
    round(percentile_cont(0.5) within group (order by t.main_minutes))::integer,
    count(t.main_minutes)::integer,
    round(percentile_cont(0.5) within group (order by t.extras_minutes))::integer,
    count(t.extras_minutes)::integer,
    round(percentile_cont(0.5) within group (order by t.full_minutes))::integer,
    count(t.full_minutes)::integer
  from game_times t
  where t.appid = any (p_appids)
  group by t.appid;
$$;

-- Only the server functions may call these.
revoke all on function public.bump_usage(text, integer) from public, anon, authenticated;
revoke all on function public.player_times(integer[]) from public, anon, authenticated;
grant execute on function public.bump_usage(text, integer) to service_role;
grant execute on function public.player_times(integer[]) to service_role;
