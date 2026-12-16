-- This project does not give table rights to the API roles by default.
-- The server functions use service_role: give it read/write on our tables.
-- The public roles (anon, authenticated) get nothing: the app never uses the database directly.

grant select, insert, update, delete on
  public.players, public.login_nonces, public.api_usage, public.game_times, public.igdb_times
  to service_role;

revoke all on
  public.players, public.login_nonces, public.api_usage, public.game_times, public.igdb_times
  from anon, authenticated;
