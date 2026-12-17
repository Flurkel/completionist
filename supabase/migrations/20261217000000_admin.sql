-- Completionist server, part 2 (app 0.5.0-beta.4): the admin panel, tickets (bug reports,
-- ideas, questions) with replies, the idea board, tester feedback, error reports, messages
-- from the team, switches and tester codes.
-- Same rules as part 1: row level security ON with NO policies, so only the server functions
-- (service_role) can read or write. Every function below is for service_role only: the
-- server functions check who you are (and your role) before they call them.

-- ---------- Players ----------
-- What the app tells the server when it starts (shown in the admin panel's player list).
alter table public.players
  add column app_version text not null default '',
  add column channel     text not null default '',
  add column os          text not null default '',
  add column blocked     boolean not null default false,
  add column block_note  text not null default '',
  add column profile_at  timestamptz;  -- when the name and picture were last read from Steam

-- The creator (same SteamID as release::CREATORS in the app).
update public.players set role = 'creator' where steam_id = '76561199045347775';

-- "Reset the daily limit" in the admin panel: Steam calls up to `allowance` don't count anymore.
alter table public.api_usage add column allowance integer not null default 0;

-- Days a player used the app (for "active players"). Kept about 13 months.
create table public.player_days (
  steam_id text not null references public.players on delete cascade,
  day      date not null default current_date,
  primary key (steam_id, day)
);
create index player_days_day on public.player_days (day);
insert into public.player_days (steam_id, day) select steam_id, day from public.api_usage on conflict do nothing;

-- Every app version a player used (to see who updated).
create table public.player_versions (
  steam_id   text not null references public.players on delete cascade,
  version    text not null check (char_length(version) between 1 and 40),
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  primary key (steam_id, version)
);

-- ---------- Tickets: bug reports, ideas and questions ----------
create table public.tickets (
  id         bigint generated always as identity primary key,
  steam_id   text not null references public.players on delete cascade,
  kind       text not null check (kind in ('bug', 'idea', 'question')),
  title      text not null check (char_length(title) between 1 and 120),
  body       text not null check (char_length(body) between 1 and 4000),
  status     text not null default 'new' check (status in ('new', 'working', 'done', 'wontfix')),
  on_board   boolean not null default false,       -- ideas: on the idea board (without a name)
  app_info   jsonb not null default '{}'::jsonb,   -- version, Windows, page... (the player saw it before sending)
  created_at timestamptz not null default now(),
  user_at    timestamptz not null default now(),   -- newest message from the player
  admin_at   timestamptz,                           -- newest answer from an admin
  user_seen  timestamptz not null default now(),   -- when the player last opened it
  admin_seen timestamptz                            -- when an admin last opened it
);
create index tickets_steam_id on public.tickets (steam_id);

create table public.ticket_messages (
  id         bigint generated always as identity primary key,
  ticket_id  bigint not null references public.tickets on delete cascade,
  steam_id   text not null,                         -- who wrote it
  admin      boolean not null default false,        -- written by an admin
  body       text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index ticket_messages_ticket on public.ticket_messages (ticket_id, id);
create index ticket_messages_steam_id on public.ticket_messages (steam_id, created_at);

-- One screenshot per ticket (deleted together with the ticket).
create table public.ticket_shots (
  ticket_id bigint primary key references public.tickets on delete cascade,
  mime      text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  data      bytea not null check (octet_length(data) between 100 and 2200000)
);

-- Thumbs up on the idea board (others only see the total).
create table public.idea_votes (
  ticket_id  bigint not null references public.tickets on delete cascade,
  steam_id   text not null references public.players on delete cascade,
  created_at timestamptz not null default now(),
  primary key (ticket_id, steam_id)
);
create index idea_votes_steam_id on public.idea_votes (steam_id);

-- ---------- Tester feedback on the changes in "What's new" ----------
create table public.feedback (
  steam_id   text not null references public.players on delete cascade,
  version    text not null check (char_length(version) between 1 and 40),
  change_id  text not null check (char_length(change_id) between 1 and 80),
  title      text not null default '' check (char_length(title) <= 200),
  vote       smallint not null default 0 check (vote between -1 and 1),
  note       text not null default '' check (char_length(note) <= 500),
  updated_at timestamptz not null default now(),
  primary key (steam_id, version, change_id)
);

-- ---------- Error reports (only from players who turned them on). Kept 90 days. ----------
create table public.error_reports (
  id          bigint generated always as identity primary key,
  steam_id    text not null references public.players on delete cascade,
  app_version text not null default '' check (char_length(app_version) <= 40),
  os          text not null default '' check (char_length(os) <= 60),
  kind        text not null default 'app' check (char_length(kind) between 1 and 30),
  message     text not null check (char_length(message) between 1 and 500),
  detail      text not null default '' check (char_length(detail) <= 4000),
  created_at  timestamptz not null default now()
);
create index error_reports_created on public.error_reports (created_at);
create index error_reports_steam_id on public.error_reports (steam_id);

-- ---------- Messages from the team (a banner at the top of the app) ----------
create table public.announcements (
  id         bigint generated always as identity primary key,
  text       text not null check (char_length(text) between 1 and 300),
  style      text not null default 'info' check (style in ('info', 'warning', 'good')),
  audience   text not null default 'all' check (audience in ('all', 'testers')),
  starts_at  timestamptz not null default now(),
  ends_at    timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

-- ---------- Switches: turn parts of the app on or off without a new version ----------
-- 'all' = everyone, 'testers' = only testers and admins, 'off' = nobody.
-- A switch the app doesn't find here counts as on.
create table public.switches (
  key        text primary key check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label      text not null default '',
  about      text not null default '',
  state      text not null default 'all' check (state in ('off', 'testers', 'all')),
  sort       integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
insert into public.switches (key, label, about, sort) values
  ('tickets',       'Bug reports and ideas',   'The form to send a bug report, an idea or a question (Help & feedback). Players can always read their own tickets and your answers.', 1),
  ('ideas',         'Idea board',              'The list of ideas where players vote with a thumbs up.', 2),
  ('error_reports', 'Error reports',           'The app sends its errors to the server (only for players who turned this on in Settings).', 3),
  ('celebrate',     '"Since last time" cards', 'The cards in the bottom right after a refresh: new achievements, level up, new 100% games.', 4),
  ('lengths',       'Shared game lengths',     'Game lengths from other players and IGDB.', 5),
  ('plan',          'Plan tab',                'The Plan tab.', 6),
  ('friends',       'Friends tab',             'The Friends tab.', 7),
  ('together',      'Play together',           'The "Play together" button in the Friends tab.', 8),
  ('discover',      'Discover tab',            'The Discover tab (game suggestions).', 9);

-- ---------- Tester codes ----------
create table public.invite_codes (
  code       text primary key check (code ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$'),
  role       text not null default 'tester' check (role = 'tester'),
  max_uses   integer not null default 1 check (max_uses between 1 and 100),
  uses       integer not null default 0,
  note       text not null default '' check (char_length(note) <= 100),
  expires_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create table public.invite_uses (
  code     text not null references public.invite_codes on delete cascade,
  steam_id text not null references public.players on delete cascade,
  used_at  timestamptz not null default now(),
  primary key (code, steam_id)
);
create index invite_uses_steam_id on public.invite_uses (steam_id);

-- ---------- For the admin panel ----------
-- Calls per server function per day (the steam function is counted in api_usage).
create table public.fn_calls (
  day   date not null default current_date,
  fn    text not null check (char_length(fn) between 1 and 30),
  calls integer not null default 0,
  primary key (day, fn)
);
-- Steam game names (for the game times check), from the Steam store.
create table public.app_names (
  appid      integer primary key,
  name       text not null default '',
  fetched_at timestamptz not null default now()
);
-- When an admin last looked at something (like the error reports).
create table public.admin_marks (
  key     text primary key,
  seen_at timestamptz not null default now()
);

alter table public.player_days     enable row level security;
alter table public.player_versions enable row level security;
alter table public.tickets         enable row level security;
alter table public.ticket_messages enable row level security;
alter table public.ticket_shots    enable row level security;
alter table public.idea_votes      enable row level security;
alter table public.feedback        enable row level security;
alter table public.error_reports   enable row level security;
alter table public.announcements   enable row level security;
alter table public.switches        enable row level security;
alter table public.invite_codes    enable row level security;
alter table public.invite_uses     enable row level security;
alter table public.fn_calls        enable row level security;
alter table public.app_names       enable row level security;
alter table public.admin_marks     enable row level security;

grant select, insert, update, delete on
  public.player_days, public.player_versions, public.tickets, public.ticket_messages, public.ticket_shots,
  public.idea_votes, public.feedback, public.error_reports, public.announcements, public.switches,
  public.invite_codes, public.invite_uses, public.fn_calls, public.app_names, public.admin_marks
  to service_role;
revoke all on
  public.player_days, public.player_versions, public.tickets, public.ticket_messages, public.ticket_shots,
  public.idea_votes, public.feedback, public.error_reports, public.announcements, public.switches,
  public.invite_codes, public.invite_uses, public.fn_calls, public.app_names, public.admin_marks
  from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

-- =====================================================================================
-- Functions
-- =====================================================================================

-- Counts one more Steam call for a player today and returns today's total (minus a reset).
-- Answers -1 when the player is blocked. Also remembers that the player used the app today.
create or replace function public.bump_usage(p_steam_id text, p_calls integer default 1)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_used integer;
begin
  if exists (select 1 from players where steam_id = p_steam_id and blocked) then
    return -1;
  end if;
  insert into api_usage (steam_id, day, calls) values (p_steam_id, current_date, p_calls)
  on conflict (steam_id, day) do update set calls = api_usage.calls + excluded.calls
  returning calls - allowance into v_used;
  insert into player_days (steam_id, day) values (p_steam_id, current_date) on conflict do nothing;
  update players set last_seen = now() where steam_id = p_steam_id and last_seen < now() - interval '5 minutes';
  return v_used;
end;
$$;

-- Counts one call of a server function (for the server meters in the admin panel).
create function public.bump_fn(p_fn text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into fn_calls (day, fn, calls) values (current_date, p_fn, 1)
  on conflict (day, fn) do update set calls = fn_calls.calls + 1;
$$;

-- Which switches are on for a player.
create function public.app_switches(p_tester boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(key, state = 'all' or (state = 'testers' and p_tester)), '{}'::jsonb) from switches;
$$;

-- The team's messages that are shown right now.
create function public.app_announcements(p_tester boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'text', text, 'style', style) order by created_at desc), '[]'::jsonb)
  from announcements
  where starts_at <= now() and (ends_at is null or ends_at > now()) and (audience = 'all' or p_tester);
$$;

-- For players without a server account (they only use their own Steam key).
create function public.app_public()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('switches', app_switches(false), 'announcements', app_announcements(false));
$$;

-- When the app starts (and every few minutes): saves the app version, Windows version and
-- update channel, and answers with the player's role, switches, messages and new replies.
-- Null = there is no account for this SteamID (deleted).
create function public.app_hello(p_steam_id text, p_version text, p_channel text, p_os text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_blocked boolean;
  v_tester boolean;
  v_admin boolean;
  v_errors_seen timestamptz;
begin
  update players set
    app_version = left(coalesce(p_version, ''), 40),
    channel = case when p_channel in ('beta', 'stable') then p_channel else '' end,
    os = left(coalesce(p_os, ''), 60),
    last_seen = now()
  where steam_id = p_steam_id
  returning role, blocked into v_role, v_blocked;
  if not found then
    return null;
  end if;
  insert into player_days (steam_id, day) values (p_steam_id, current_date) on conflict do nothing;
  if coalesce(p_version, '') <> '' then
    insert into player_versions (steam_id, version) values (p_steam_id, left(p_version, 40))
    on conflict (steam_id, version) do update set last_seen = now();
  end if;
  v_tester := v_role in ('tester', 'admin', 'creator');
  v_admin := v_role in ('admin', 'creator');
  select seen_at into v_errors_seen from admin_marks where key = 'errors_seen';
  return jsonb_build_object(
    'role', v_role,
    'blocked', v_blocked,
    'switches', app_switches(v_tester),
    'announcements', app_announcements(v_tester),
    'unread', (select count(*) from tickets t where t.steam_id = p_steam_id and t.admin_at > t.user_seen),
    'admin', case when v_admin then jsonb_build_object(
      'tickets', (select count(*) from tickets t where t.admin_seen is null or t.user_at > t.admin_seen),
      'errors', (select count(distinct e.message) from error_reports e
                 where e.created_at > coalesce(v_errors_seen, '-infinity'::timestamptz))
    ) end);
end;
$$;

-- ---------- Tickets ----------

-- A new ticket from a player, with an optional screenshot. At most 10 per player per day.
create function public.create_ticket(p_steam_id text, p_kind text, p_title text, p_body text, p_public boolean,
                                     p_app_info jsonb, p_shot_mime text, p_shot_b64 text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  if (select count(*) from tickets where steam_id = p_steam_id and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('error', 'limit');
  end if;
  insert into tickets (steam_id, kind, title, body, on_board, app_info)
  values (p_steam_id, p_kind, p_title, p_body, p_kind = 'idea' and coalesce(p_public, false), coalesce(p_app_info, '{}'::jsonb))
  returning id into v_id;
  if p_shot_b64 is not null and p_shot_mime is not null then
    insert into ticket_shots (ticket_id, mime, data) values (v_id, p_shot_mime, decode(p_shot_b64, 'base64'));
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

-- One ticket with its replies. Players only get their own. Opening it marks it as read.
create function public.ticket_detail(p_id bigint, p_viewer text, p_admin boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t tickets;
begin
  select * into t from tickets where id = p_id;
  if not found or (not p_admin and t.steam_id <> p_viewer) then
    return null;
  end if;
  if p_admin then
    update tickets set admin_seen = now() where id = p_id;
  else
    update tickets set user_seen = now() where id = p_id;
  end if;
  return jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'title', t.title, 'body', t.body, 'status', t.status, 'onBoard', t.on_board,
    'createdAt', t.created_at, 'mine', t.steam_id = p_viewer, 'appInfo', t.app_info,
    'author', (select jsonb_build_object('steamId', p.steam_id, 'name', p.name, 'avatar', p.avatar, 'role', p.role,
                 'version', p.app_version, 'os', p.os, 'channel', p.channel, 'blocked', p.blocked)
               from players p where p.steam_id = t.steam_id and p_admin),
    'votes', (select count(*) from idea_votes v where v.ticket_id = t.id),
    'shot', (select 'data:' || s.mime || ';base64,' || translate(encode(s.data, 'base64'), E'\n', '')
             from ticket_shots s where s.ticket_id = t.id),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.id, 'admin', m.admin, 'body', m.body, 'createdAt', m.created_at, 'mine', m.steam_id = p_viewer,
        'name', case when m.admin or p_admin then (select p.name from players p where p.steam_id = m.steam_id) end
      ) order by m.id), '[]'::jsonb) from ticket_messages m where m.ticket_id = t.id));
end;
$$;

-- A reply on a ticket. Players reply on their own tickets (at most 50 replies a day), admins
-- on any ticket. A player's reply on a finished ticket opens it again.
create function public.ticket_reply(p_id bigint, p_steam_id text, p_admin boolean, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner text;
begin
  select steam_id into v_owner from tickets where id = p_id;
  if not found or (not p_admin and v_owner <> p_steam_id) then
    return jsonb_build_object('error', 'not found');
  end if;
  if not p_admin and (select count(*) from ticket_messages
                      where steam_id = p_steam_id and created_at > now() - interval '1 day') >= 50 then
    return jsonb_build_object('error', 'limit');
  end if;
  insert into ticket_messages (ticket_id, steam_id, admin, body) values (p_id, p_steam_id, p_admin, p_body);
  if p_admin then
    update tickets set admin_at = now(), admin_seen = now() where id = p_id;
  else
    update tickets set user_at = now(), user_seen = now(),
      status = case when status in ('done', 'wontfix') then 'new' else status end
    where id = p_id;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- The player's own tickets, newest activity first.
create function public.my_tickets(p_steam_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'kind', t.kind, 'title', t.title, 'status', t.status, 'onBoard', t.on_board,
      'createdAt', t.created_at, 'updatedAt', greatest(t.user_at, coalesce(t.admin_at, t.user_at)),
      'unread', coalesce(t.admin_at > t.user_seen, false),
      'replies', (select count(*) from ticket_messages m where m.ticket_id = t.id and m.admin),
      'votes', (select count(*) from idea_votes v where v.ticket_id = t.id)
    ) order by greatest(t.user_at, coalesce(t.admin_at, t.user_at)) desc), '[]'::jsonb)
  from tickets t where t.steam_id = p_steam_id;
$$;

-- The idea board: ideas on the board (no names), their votes, and whether you voted.
create function public.idea_board(p_steam_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(x.j order by x.votes desc, x.created_at desc), '[]'::jsonb)
  from (
    select t.created_at, v.n as votes,
      jsonb_build_object('id', t.id, 'title', t.title, 'body', t.body, 'status', t.status, 'createdAt', t.created_at,
        'votes', v.n,
        'voted', exists (select 1 from idea_votes iv where iv.ticket_id = t.id and iv.steam_id = p_steam_id),
        'mine', t.steam_id = p_steam_id) as j
    from tickets t
    cross join lateral (select count(*) as n from idea_votes iv where iv.ticket_id = t.id) v
    where t.kind = 'idea' and t.on_board
    order by t.created_at desc
    limit 300
  ) x;
$$;

-- Thumbs up (p_on) or not for an idea on the board. Not on your own idea.
create function public.vote_idea(p_id bigint, p_steam_id text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from tickets where id = p_id and kind = 'idea' and on_board and steam_id <> p_steam_id) then
    return jsonb_build_object('error', 'not found');
  end if;
  if p_on then
    insert into idea_votes (ticket_id, steam_id) values (p_id, p_steam_id) on conflict do nothing;
  else
    delete from idea_votes where ticket_id = p_id and steam_id = p_steam_id;
  end if;
  return jsonb_build_object('votes', (select count(*) from idea_votes where ticket_id = p_id), 'voted', p_on);
end;
$$;

-- ---------- Error reports, tester codes, your own data ----------

-- Error reports from the app: at most 10 per call and 30 per player per day.
create function public.add_errors(p_steam_id text, p_version text, p_os text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room integer;
  v_added integer;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    return 0;
  end if;
  v_room := 30 - (select count(*) from error_reports where steam_id = p_steam_id and created_at > now() - interval '1 day');
  if v_room <= 0 then
    return 0;
  end if;
  insert into error_reports (steam_id, app_version, os, kind, message, detail)
  select p_steam_id, left(coalesce(p_version, ''), 40), left(coalesce(p_os, ''), 60),
    left(coalesce(nullif(e.i->>'kind', ''), 'app'), 30), left(e.i->>'message', 500), left(coalesce(e.i->>'detail', ''), 4000)
  from jsonb_array_elements(p_items) with ordinality as e(i, n)
  where coalesce(e.i->>'message', '') <> '' and e.n <= least(10, v_room);
  get diagnostics v_added = row_count;
  return v_added;
end;
$$;

-- A tester code makes a player a tester. Answers 'ok', 'already', 'unknown', 'expired' or 'used'.
create function public.redeem_invite(p_steam_id text, p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  c invite_codes;
  v_role text;
begin
  select role into v_role from players where steam_id = p_steam_id;
  if not found then
    return 'unknown';
  end if;
  if v_role <> 'player' then
    return 'already';
  end if;
  select * into c from invite_codes where code = upper(btrim(p_code)) for update;
  if not found then
    return 'unknown';
  end if;
  if c.expires_at is not null and c.expires_at < now() then
    return 'expired';
  end if;
  if c.uses >= c.max_uses then
    return 'used';
  end if;
  insert into invite_uses (code, steam_id) values (c.code, p_steam_id) on conflict do nothing;
  if not found then
    return 'used';
  end if;
  update invite_codes set uses = uses + 1 where code = c.code;
  update players set role = c.role where steam_id = p_steam_id;
  return 'ok';
end;
$$;

-- Everything the server has about a player (Privacy & terms: "See my server data").
create function public.my_data(p_steam_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'account', (select jsonb_build_object('steam_id', steam_id, 'name', name, 'avatar', avatar, 'role', role,
        'created_at', created_at, 'last_seen', last_seen, 'app_version', app_version, 'channel', channel,
        'os', os, 'blocked', blocked)
      from players where steam_id = p_steam_id),
    'gameTimes', (select coalesce(jsonb_agg(jsonb_build_object('appid', appid, 'main_minutes', main_minutes,
        'extras_minutes', extras_minutes, 'full_minutes', full_minutes, 'updated_at', updated_at) order by appid), '[]'::jsonb)
      from game_times where steam_id = p_steam_id),
    'steamRequestsPerDay', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'calls', calls) order by day desc), '[]'::jsonb)
      from api_usage where steam_id = p_steam_id),
    'daysUsed', (select count(*) from player_days where steam_id = p_steam_id),
    'versions', (select coalesce(jsonb_agg(version order by first_seen), '[]'::jsonb) from player_versions where steam_id = p_steam_id),
    'tickets', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'title', title, 'status', status,
        'created_at', created_at) order by id), '[]'::jsonb)
      from tickets where steam_id = p_steam_id),
    'ideaVotes', (select count(*) from idea_votes where steam_id = p_steam_id),
    'feedback', (select count(*) from feedback where steam_id = p_steam_id),
    'errorReports', (select count(*) from error_reports where steam_id = p_steam_id),
    'testerCodes', (select count(*) from invite_uses where steam_id = p_steam_id));
$$;

-- ---------- Admin panel (the admin server function checks the role before calling these) ----------

-- Removes old data that isn't needed anymore.
create function public.admin_cleanup()
returns void
language sql
security definer
set search_path = public
as $$
  delete from error_reports where created_at < now() - interval '90 days';
  delete from player_days where day < current_date - 400;
  delete from fn_calls where day < current_date - 400;
  delete from login_nonces where used_at < now() - interval '1 day';
  delete from announcements where ends_at < now() - interval '60 days';
$$;

-- Numbers and charts for the Overview.
create function public.admin_overview()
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
        + (select coalesce(sum(calls), 0) from api_usage where day >= date_trunc('month', current_date)::date),
      'databaseBytes', pg_database_size(current_database()),
      'shotsBytes', (select coalesce(sum(octet_length(data)), 0) from ticket_shots)),
    'attention', jsonb_build_object(
      'newTickets', (select count(*) from tickets where admin_seen is null or user_at > admin_seen),
      'openTickets', (select count(*) from tickets where status in ('new', 'working')),
      'newErrors', (select count(distinct message) from error_reports
        where created_at > coalesce((select seen_at from admin_marks where key = 'errors_seen'), '-infinity'::timestamptz)),
      'errorsWeek', (select count(*) from error_reports where created_at > now() - interval '7 days')));
$$;

-- Every player, most recently online first.
create function public.admin_players()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'steamId', p.steam_id, 'name', p.name, 'avatar', p.avatar, 'role', p.role,
      'version', p.app_version, 'channel', p.channel, 'os', p.os, 'blocked', p.blocked,
      'createdAt', p.created_at, 'lastSeen', p.last_seen, 'profileAt', p.profile_at,
      'days30', (select count(*) from player_days d where d.steam_id = p.steam_id and d.day > current_date - 30),
      'tickets', (select count(*) from tickets t where t.steam_id = p.steam_id),
      'errors', (select count(*) from error_reports e where e.steam_id = p.steam_id)
    ) order by p.last_seen desc), '[]'::jsonb)
  from (select * from players order by last_seen desc limit 5000) p;
$$;

-- One player, with everything the server has about them. Null = no such player.
create function public.admin_player(p_steam_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'steamId', p.steam_id, 'name', p.name, 'avatar', p.avatar, 'role', p.role,
    'version', p.app_version, 'channel', p.channel, 'os', p.os, 'blocked', p.blocked, 'blockNote', p.block_note,
    'createdAt', p.created_at, 'lastSeen', p.last_seen,
    'today', (select jsonb_build_object('calls', u.calls, 'allowance', u.allowance)
              from api_usage u where u.steam_id = p.steam_id and u.day = current_date),
    'usage', (select coalesce(jsonb_agg(jsonb_build_object('day', u.day, 'calls', u.calls) order by u.day desc), '[]'::jsonb)
              from (select day, calls from api_usage u where u.steam_id = p.steam_id order by day desc limit 14) u),
    'days', (select coalesce(jsonb_agg(d.day order by d.day desc), '[]'::jsonb)
             from player_days d where d.steam_id = p.steam_id and d.day > current_date - 60),
    'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'firstSeen', v.first_seen,
                   'lastSeen', v.last_seen) order by v.first_seen desc), '[]'::jsonb)
                 from player_versions v where v.steam_id = p.steam_id),
    'tickets', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'title', t.title,
                  'status', t.status, 'createdAt', t.created_at) order by t.id desc), '[]'::jsonb)
                from tickets t where t.steam_id = p.steam_id),
    'errors', (select coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'message', e.message, 'version', e.app_version,
                 'createdAt', e.created_at) order by e.id desc), '[]'::jsonb)
               from (select * from error_reports e where e.steam_id = p.steam_id order by id desc limit 20) e),
    'feedback', (select count(*) from feedback f where f.steam_id = p.steam_id),
    'times', (select count(*) from game_times g where g.steam_id = p.steam_id),
    'votes', (select count(*) from idea_votes v where v.steam_id = p.steam_id),
    'codes', (select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'usedAt', i.used_at)), '[]'::jsonb)
              from invite_uses i where i.steam_id = p.steam_id))
  from players p where p.steam_id = p_steam_id;
$$;

-- All tickets (newest activity first).
create function public.admin_tickets()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'kind', t.kind, 'title', t.title, 'status', t.status, 'onBoard', t.on_board,
      'createdAt', t.created_at, 'updatedAt', greatest(t.user_at, coalesce(t.admin_at, t.user_at)),
      'new', t.admin_seen is null or t.user_at > t.admin_seen,
      'author', jsonb_build_object('steamId', p.steam_id, 'name', p.name, 'avatar', p.avatar),
      'version', t.app_info->>'version',
      'messages', (select count(*) from ticket_messages m where m.ticket_id = t.id),
      'votes', (select count(*) from idea_votes v where v.ticket_id = t.id),
      'shot', exists (select 1 from ticket_shots s where s.ticket_id = t.id)
    ) order by greatest(t.user_at, coalesce(t.admin_at, t.user_at)) desc), '[]'::jsonb)
  from (select * from tickets order by greatest(user_at, coalesce(admin_at, user_at)) desc limit 1000) t
  join players p on p.steam_id = t.steam_id;
$$;

-- Error reports grouped by message, newest first, with the 5 newest of each.
create function public.admin_errors()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with seen as (
    select coalesce((select seen_at from admin_marks where key = 'errors_seen'), '-infinity'::timestamptz) as seen_at
  ),
  g as (
    select e.message, min(e.kind) as kind, count(*) as n, count(distinct e.steam_id) as players,
      jsonb_agg(distinct e.app_version) as versions, min(e.created_at) as first_seen, max(e.created_at) as last_seen
    from error_reports e
    group by e.message
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'message', g.message, 'kind', g.kind, 'count', g.n, 'players', g.players, 'versions', g.versions,
      'firstSeen', g.first_seen, 'lastSeen', g.last_seen, 'new', g.last_seen > (select seen_at from seen),
      'recent', (select coalesce(jsonb_agg(jsonb_build_object('detail', r.detail, 'version', r.app_version, 'os', r.os,
          'createdAt', r.created_at, 'steamId', r.steam_id,
          'name', (select p.name from players p where p.steam_id = r.steam_id)) order by r.id desc), '[]'::jsonb)
        from (select * from error_reports r where r.message = g.message order by r.id desc limit 5) r)
    ) order by g.last_seen desc), '[]'::jsonb)
  from g;
$$;

-- Per app version: players, tickets, errors and tester feedback.
create function public.admin_versions()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with v as (
    select version from player_versions
    union select version from feedback
    union select app_version from error_reports
    union select app_info->>'version' from tickets
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'version', v.version,
      'now', (select count(*) from players p where p.app_version = v.version and p.last_seen > now() - interval '30 days'),
      'ever', (select count(*) from player_versions pv where pv.version = v.version),
      'firstSeen', (select min(pv.first_seen) from player_versions pv where pv.version = v.version),
      'tickets', (select count(*) from tickets t where t.app_info->>'version' = v.version),
      'bugs', (select count(*) from tickets t where t.app_info->>'version' = v.version and t.kind = 'bug'),
      'errors', (select count(*) from error_reports e where e.app_version = v.version),
      'errorPlayers', (select count(distinct e.steam_id) from error_reports e where e.app_version = v.version),
      'likes', (select count(*) from feedback f where f.version = v.version and f.vote > 0),
      'dislikes', (select count(*) from feedback f where f.version = v.version and f.vote < 0),
      'notes', (select count(*) from feedback f where f.version = v.version and f.note <> '')
    )), '[]'::jsonb)
  from v where coalesce(v.version, '') <> '';
$$;

-- Tester feedback for one version, per change.
create function public.admin_feedback(p_version text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'change', c.change_id, 'title', c.title, 'likes', c.likes, 'dislikes', c.dislikes, 'items', c.items
    ) order by c.change_id), '[]'::jsonb)
  from (
    select f.change_id, max(f.title) as title,
      count(*) filter (where f.vote > 0) as likes,
      count(*) filter (where f.vote < 0) as dislikes,
      jsonb_agg(jsonb_build_object('steamId', f.steam_id, 'name', p.name, 'vote', f.vote, 'note', f.note,
        'updatedAt', f.updated_at) order by f.updated_at desc) as items
    from feedback f join players p on p.steam_id = f.steam_id
    where f.version = p_version
    group by f.change_id
  ) c;
$$;

-- Game times players typed in, newest first. "odd" = probably wrong: more than 2,000 hours,
-- or more than 3 times off from the middle value when 3 or more players entered one.
create function public.admin_times(p_odd boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with med as (
    select appid, percentile_cont(0.5) within group (order by full_minutes) as med, count(full_minutes) as n
    from game_times group by appid
  ),
  t_rows as (
    select g.steam_id, g.appid, g.main_minutes, g.extras_minutes, g.full_minutes, g.updated_at,
      p.name as player, coalesce(a.name, '') as game, m.med, m.n,
      coalesce(g.full_minutes > 120000
        or (m.n >= 3 and g.full_minutes > 3 * m.med)
        or (m.n >= 3 and g.full_minutes * 3 < m.med), false) as odd
    from game_times g
    join players p on p.steam_id = g.steam_id
    left join med m on m.appid = g.appid
    left join app_names a on a.appid = g.appid
  )
  select jsonb_build_object(
    'total', (select count(*) from game_times),
    'players', (select count(distinct steam_id) from game_times),
    'games', (select count(distinct appid) from game_times),
    'odd', (select count(*) from t_rows where odd),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
        'steamId', r.steam_id, 'player', r.player, 'appid', r.appid, 'game', r.game,
        'main', r.main_minutes, 'extras', r.extras_minutes, 'full', r.full_minutes,
        'median', round(r.med)::integer, 'entries', r.n, 'odd', r.odd, 'updatedAt', r.updated_at
      ) order by r.updated_at desc), '[]'::jsonb)
      from (select * from t_rows where not p_odd or odd order by updated_at desc limit 500) r));
$$;

-- Only the server functions may call these.
revoke all on function
  public.bump_usage(text, integer), public.bump_fn(text), public.app_switches(boolean), public.app_announcements(boolean),
  public.app_public(), public.app_hello(text, text, text, text),
  public.create_ticket(text, text, text, text, boolean, jsonb, text, text), public.ticket_detail(bigint, text, boolean),
  public.ticket_reply(bigint, text, boolean, text), public.my_tickets(text), public.idea_board(text),
  public.vote_idea(bigint, text, boolean), public.add_errors(text, text, text, jsonb), public.redeem_invite(text, text),
  public.my_data(text), public.admin_cleanup(), public.admin_overview(), public.admin_players(), public.admin_player(text),
  public.admin_tickets(), public.admin_errors(), public.admin_versions(), public.admin_feedback(text), public.admin_times(boolean)
  from public, anon, authenticated;
grant execute on function
  public.bump_usage(text, integer), public.bump_fn(text), public.app_switches(boolean), public.app_announcements(boolean),
  public.app_public(), public.app_hello(text, text, text, text),
  public.create_ticket(text, text, text, text, boolean, jsonb, text, text), public.ticket_detail(bigint, text, boolean),
  public.ticket_reply(bigint, text, boolean, text), public.my_tickets(text), public.idea_board(text),
  public.vote_idea(bigint, text, boolean), public.add_errors(text, text, text, jsonb), public.redeem_invite(text, text),
  public.my_data(text), public.admin_cleanup(), public.admin_overview(), public.admin_players(), public.admin_player(text),
  public.admin_tickets(), public.admin_errors(), public.admin_versions(), public.admin_feedback(text), public.admin_times(boolean)
  to service_role;
