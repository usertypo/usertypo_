-- Stat leaderboards: XP over a time frame comes from xp_events (one row per XP award),
-- so the XP board gets a weekly view, and daily becomes the last 24 hours like the
-- WPM and time boards (it was the UTC day's daily_xp).
--   xp: alltime = total_xp; daily / weekly = sum of xp_events.xp_awarded in the last
--       24 hours / 7 days.
-- Otherwise identical to 20261212_stat_leaderboards.sql.

create index if not exists xp_events_created_idx
  on public.xp_events (created_at desc);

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
  -- XP earned in the time frame (xp board, daily/weekly only)
  earned as (
    select xe.user_id, coalesce(sum(xe.xp_awarded), 0)::integer as xp
    from public.xp_events xe
    cross join params
    where params.stat = 'xp'
      and params.since is not null
      and xe.created_at >= params.since
      and xe.user_id in (select e.user_id from eligible e)
    group by xe.user_id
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
          when params.since is not null then coalesce(x.xp, 0)
          else coalesce(up.total_xp, 0)
        end)::numeric
      end as value
    from eligible e
    cross join params
    left join public.user_progression up on up.user_id = e.user_id
    left join typed t on t.user_id = e.user_id
    left join earned x on x.user_id = e.user_id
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
