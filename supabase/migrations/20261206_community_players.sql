-- Community page: list every player in a seeded random order, with level/XP
-- for the avatar ring and their all-time timed 30s global rank + WPM.
--
-- Visibility:
--   * Callable by guests and signed-in users.
--   * Players who blocked the viewer are left out.
--   * Banned players and profiles without a username are left out.
--   * Private / friends-only players are listed; opening their profile card
--     still follows get_public_profile_card's rules.
--
-- Rank uses the same eligibility as get_leaderboard('time', 30, 'alltime'),
-- so the number matches the Leaderboards page.
--
-- p_seed keeps the shuffle stable while paging through one visit; a new seed
-- gives a new order.

create or replace function public.list_community_players(
  p_seed text default '',
  p_limit integer default 30,
  p_offset integer default 0
)
returns table (
  user_id text,
  username text,
  avatar_url text,
  level integer,
  percent_to_next numeric,
  rank_30 bigint,
  wpm_30 numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select nullif(trim(coalesce(auth.jwt() ->> 'sub', '')), '') as user_id
  ),
  user_test_counts as (
    select ts.user_id, count(*)::integer as completed_tests
    from public.typing_sessions ts
    where ts.failed = false
    group by ts.user_id
  ),
  filtered_sessions as (
    select ts.user_id, ts.wpm, ts.accuracy, ts.created_at
    from public.typing_sessions ts
    inner join public.profiles p on p.user_id = ts.user_id
    left join user_test_counts utc on utc.user_id = ts.user_id
    where ts.mode = 'time'
      and ts.amount = 30
      and ts.failed = false
      and coalesce(ts.adapt_refine, false) = false
      and lower(coalesce(nullif(trim(ts.language), ''), 'english')) ~ '^english(_[0-9]+k)?$'
      and ts.accuracy >= 75
      and ts.wpm >= 30
      and p.show_on_leaderboard = true
      and coalesce(utc.completed_tests, 0) >= 50
  ),
  best_per_user as (
    select distinct on (fs.user_id)
      fs.user_id, fs.wpm, fs.accuracy, fs.created_at as session_created_at
    from filtered_sessions fs
    order by fs.user_id, fs.wpm desc, fs.accuracy desc nulls last, fs.created_at asc
  ),
  ranked as (
    select
      row_number() over (
        order by bpu.wpm desc, bpu.accuracy desc nulls last, bpu.session_created_at asc
      ) as rank,
      bpu.user_id,
      bpu.wpm
    from best_per_user bpu
  )
  select
    p.user_id,
    p.username,
    nullif(btrim(p.avatar_url), '') as avatar_url,
    coalesce(up.level, 1) as level,
    case
      when public.xp_needed_for_level(coalesce(up.level, 1)) > 0
        then round((coalesce(up.xp_into_level, 0)::numeric / public.xp_needed_for_level(coalesce(up.level, 1))) * 1000) / 10
      else 0
    end as percent_to_next,
    r.rank as rank_30,
    r.wpm as wpm_30
  from public.profiles p
  cross join me
  left join public.user_progression up on up.user_id = p.user_id
  left join ranked r on r.user_id = p.user_id
  where p.username is not null
    and btrim(p.username) <> ''
    and coalesce(p.is_banned, false) = false
    and p.user_id not like 'guest_%'
    and (
      me.user_id is null
      or not exists (
        select 1 from public.user_blocks ub
        where ub.blocker_id = p.user_id
          and ub.blocked_id = me.user_id
      )
    )
  order by md5(p.user_id || coalesce(p_seed, '')), p.user_id
  limit least(greatest(coalesce(p_limit, 30), 1), 60)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.list_community_players(text, integer, integer) from public;
grant execute on function public.list_community_players(text, integer, integer) to anon, authenticated;
