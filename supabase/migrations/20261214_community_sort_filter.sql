-- Community page: sort and filter.
--
-- follower_counts mirrors the follower totals kept in Cloudflare D1 (notifications
-- `follows` table), so players can be sorted by followers in the same query as the
-- search, filters and paging. The chat worker upserts a player's row whenever a
-- follow, unfollow or block changes it (one write per user action, nothing polled).
-- Only the service role writes it; nobody reads it directly.
--
-- list_community_players gains:
--   p_sort:    'random' (default, the per-visit shuffle) | 'newest' | 'oldest'
--              (date joined) | 'rank' (all-time 30s rank, unranked last) | 'followers'
--   p_country: two-letter country code, or null for all
--   p_min_wpm / p_max_wpm: all-time 30s leaderboard WPM range; setting either one
--              keeps only ranked players
-- and returns followers. Rows, rules and ranking are otherwise as in 20261209.
--
-- list_community_countries: countries that have players on the page, for the filter.

create table if not exists public.follower_counts (
  user_id text primary key,
  followers integer not null default 0 check (followers >= 0),
  updated_at timestamptz not null default now()
);

alter table public.follower_counts enable row level security;
revoke all on public.follower_counts from anon, authenticated;

create index if not exists follower_counts_followers_idx
  on public.follower_counts (followers desc);

drop function if exists public.list_community_players(text, integer, integer, text);

create or replace function public.list_community_players(
  p_seed text default '',
  p_limit integer default 30,
  p_offset integer default 0,
  p_query text default '',
  p_sort text default 'random',
  p_country text default null,
  p_min_wpm numeric default null,
  p_max_wpm numeric default null
)
returns table (
  user_id text,
  username text,
  avatar_url text,
  level integer,
  percent_to_next numeric,
  rank_30 bigint,
  wpm_30 numeric,
  joined_at timestamptz,
  country_code text,
  followers integer,
  is_friend boolean,
  is_blocked boolean,
  request_id uuid,
  request_dir text,
  total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select nullif(trim(coalesce(auth.jwt() ->> 'sub', '')), '') as user_id
  ),
  q as (
    -- Escape LIKE wildcards so the search is literal.
    select
      replace(replace(replace(trim(coalesce(p_query, '')), '\', '\\'), '%', '\%'), '_', '\_') as term,
      lower(coalesce(nullif(trim(p_sort), ''), 'random')) as sort,
      case when upper(trim(coalesce(p_country, ''))) ~ '^[A-Z]{2}$' then upper(trim(p_country)) end as country,
      p_min_wpm as min_wpm,
      p_max_wpm as max_wpm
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
    r.wpm as wpm_30,
    p.created_at as joined_at,
    case when p.country_code ~ '^[A-Za-z]{2}$' then upper(p.country_code) end as country_code,
    coalesce(fc.followers, 0) as followers,
    (me.user_id is not null and p.user_id <> me.user_id and public._friendship_exists(me.user_id, p.user_id)) as is_friend,
    (me.user_id is not null and exists (
      select 1 from public.user_blocks ub2
      where ub2.blocker_id = me.user_id and ub2.blocked_id = p.user_id
    )) as is_blocked,
    pr.id as request_id,
    case when pr.id is null then null when pr.from_user_id = me.user_id then 'out' else 'in' end as request_dir,
    count(*) over () as total_count
  from public.profiles p
  cross join me
  cross join q
  left join public.user_progression up on up.user_id = p.user_id
  left join ranked r on r.user_id = p.user_id
  left join public.follower_counts fc on fc.user_id = p.user_id
  left join lateral (
    select fr.id, fr.from_user_id
    from public.friend_requests fr
    where me.user_id is not null
      and fr.status = 'pending'
      and ((fr.from_user_id = me.user_id and fr.to_user_id = p.user_id)
        or (fr.from_user_id = p.user_id and fr.to_user_id = me.user_id))
    order by fr.created_at desc
    limit 1
  ) pr on true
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
    and (
      q.term = ''
      or p.username ilike '%' || q.term || '%'
      or p.public_id ilike q.term || '%'
    )
    and (q.country is null or upper(p.country_code) = q.country)
    and (q.min_wpm is null or r.wpm >= q.min_wpm)
    and (q.max_wpm is null or r.wpm <= q.max_wpm)
  order by
    case when q.sort = 'newest' then p.created_at end desc nulls last,
    case when q.sort = 'oldest' then p.created_at end asc nulls last,
    case when q.sort = 'rank' then r.rank end asc nulls last,
    case when q.sort = 'followers' then coalesce(fc.followers, 0) end desc nulls last,
    md5(p.user_id || coalesce(p_seed, '')), p.user_id
  limit least(greatest(coalesce(p_limit, 30), 1), 60)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.list_community_players(text, integer, integer, text, text, text, numeric, numeric) from public;
grant execute on function public.list_community_players(text, integer, integer, text, text, text, numeric, numeric) to anon, authenticated;

create or replace function public.list_community_countries()
returns table (code text, players bigint)
language sql
stable
security definer
set search_path = public
as $$
  select upper(p.country_code) as code, count(*) as players
  from public.profiles p
  where p.username is not null
    and btrim(p.username) <> ''
    and coalesce(p.is_banned, false) = false
    and p.user_id not like 'guest_%'
    and p.country_code ~ '^[A-Za-z]{2}$'
  group by upper(p.country_code)
  order by count(*) desc, upper(p.country_code);
$$;

revoke all on function public.list_community_countries() from public;
grant execute on function public.list_community_countries() to anon, authenticated;
