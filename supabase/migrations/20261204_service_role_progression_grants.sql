-- Give the Workers' service_role the table access they already rely on.
--
-- Production grants service_role access table by table (see 20260929_admin_tools.sql),
-- and user_progression / xp_events were never granted. As a result, in production:
--   * the admin Worker's user details (progressionFor) got 403 reading user_progression
--   * the admin "purge scores" action deleted scores, then failed to reset XP
--     (xp_events DELETE and user_progression PATCH/POST all returned 403)
--   * the multiplayer Worker's level lookup returned 403 (~45 times a day)
--
-- DELETE with a WHERE filter also needs SELECT, hence select on xp_events.

grant select, insert, update on table public.user_progression to service_role;
grant select, delete on table public.xp_events to service_role;
