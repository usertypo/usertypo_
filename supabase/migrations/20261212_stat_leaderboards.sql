-- Stat leaderboards: XP, streak and time typed, next to the WPM boards.
--
--   get_stat_leaderboard(p_stat, p_timeframe, p_scope, p_country_code, p_limit)
--     p_stat:      'xp' | 'streak' | 'time'
--     p_timeframe: 'alltime' | 'weekly' | 'daily'
--                  xp:     alltime = total XP, daily = XP earned today (UTC day, same as the
--                          daily XP cap); weekly is treated as alltime (not tracked per week)
--                  streak: current streak (still alive: played today or yesterday, UTC);
--                          timeframe ignored
--                  time:   seconds typed in saved tests, last 24h / 7 days / all time
--                          (the same totals the profile box sums for one player)
--     p_scope:     'global' | 'country' | 'friends' (friends uses the caller's sign-in;
--                  global/country don't depend on the caller, so the worker can cache them)
--
-- Same eligibility as the WPM boards: show_on_leaderboard, not banned, not a guest.
-- Blocked avatars are blanked by the client (finalizeEntries), as for WPM boards.

create index if not exists typing_sessions_created_idx
  on public.typing_sessions (created_at desc);

create or replace function public.get_stat_leaderboard(
  p_stat text,
  p_timeframe text default 'alltime',
  p_scope text default 'global',
  p_country_code text default null,
  p_limit integer default 100
)
returns table (
  rank bigint,
  user_id text,
  username text,
  avatar_url text,
  country_code text,
  level integer,
  percent_to_next numeric,
  value numeric,
  total_xp integer,
  current_streak integer,
  longest_streak integer,
  tests integer,
  seconds integer
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select
      lower(coalesce(p_stat, 'xp')) as stat,
      lower(coalesce(p_timeframe, 'alltime')) as tf,
      lower(coalesce(p_scope, 'global')) as scope,
      upper(nullif(trim(coalesce(p_country_code, '')), '')) as country,
      nullif(trim(coalesce(auth.jwt() ->> 'sub', '')), '') as me,
      (timezone('utc', now()))::date as today,
      case lower(coalesce(p_timeframe, 'alltime'))
        when 'daily' then timezone('utc', now()) - interval '24 hours'
        when 'weekly' then timezone('utc', now()) - interval '7 days'
        else null
      end as since
  ),
  eligible as (
    select p.user_id, p.username, p.display_name, p.avatar_url, p.country_code
    from public.profiles p
    cross join params
    where coalesce(p.show_on_leaderboard, true) = true
      and coalesce(p.is_banned, false) = false
      and p.user_id not like 'guest_%'
      and coalesce(nullif(btrim(p.username), ''), nullif(btrim(p.display_name), '')) is not null
      and (
        params.scope = 'global'
        or (params.scope = 'country' and params.country is not null and upper(p.country_code) = params.country)
        or (params.scope = 'friends' and params.me is not null
            and (p.user_id = params.me or public._friendship_exists(params.me, p.user_id)))
      )
  ),
  -- Time typed (only computed for the time board)
  typed as (
    select ts.user_id,
           coalesce(sum(greatest(ts.duration_seconds, 0)), 0)::integer as seconds,
           count(*)::integer as tests
    from public.typing_sessions ts
    cross join params
    where params.stat = 'time'
      and (params.since is null or ts.created_at >= params.since)
      and ts.user_id in (select e.user_id from eligible e)
    group by ts.user_id
  ),
  scored as (
    select
      e.*,
      up.level,
      up.xp_into_level,
      coalesce(up.total_xp, 0) as total_xp,
      case when up.last_play_date >= params.today - 1 then coalesce(up.current_streak, 0) else 0 end as live_streak,
      coalesce(up.longest_streak, 0) as longest_streak,
      t.seconds,
      t.tests,
      case params.stat
        when 'time' then coalesce(t.seconds, 0)::numeric
        when 'streak' then (case when up.last_play_date >= params.today - 1 then coalesce(up.current_streak, 0) else 0 end)::numeric
        else (case
          when params.tf = 'daily' then (case when up.daily_xp_date = params.today then coalesce(up.daily_xp, 0) else 0 end)
          else coalesce(up.total_xp, 0)
        end)::numeric
      end as value
    from eligible e
    cross join params
    left join public.user_progression up on up.user_id = e.user_id
    left join typed t on t.user_id = e.user_id
  ),
  ranked as (
    select
      row_number() over (order by s.value desc, s.total_xp desc, s.user_id) as rank,
      s.*
    from scored s
    where s.value > 0
  )
  select
    r.rank,
    r.user_id,
    coalesce(nullif(btrim(r.username), ''), r.display_name, 'Player') as username,
    nullif(btrim(r.avatar_url), '') as avatar_url,
    case when r.country_code ~ '^[A-Za-z]{2}$' then upper(r.country_code) end as country_code,
    coalesce(r.level, 1) as level,
    case
      when public.xp_needed_for_level(coalesce(r.level, 1)) > 0
        then round((coalesce(r.xp_into_level, 0)::numeric / public.xp_needed_for_level(coalesce(r.level, 1))) * 1000) / 10
      else 0
    end as percent_to_next,
    r.value,
    r.total_xp,
    r.live_streak as current_streak,
    r.longest_streak,
    coalesce(r.tests, (select count(*)::integer from public.typing_sessions ts2 where ts2.user_id = r.user_id)) as tests,
    coalesce(r.seconds, 0) as seconds
  from ranked r
  order by r.rank
  limit least(greatest(coalesce(p_limit, 100), 1), 100);
$$;

revoke all on function public.get_stat_leaderboard(text, text, text, text, integer) from public;
grant execute on function public.get_stat_leaderboard(text, text, text, text, integer) to anon, authenticated;
