-- Leaderboards podium: the extra details the Community tiles show for the top three
-- (joined date, and whether they're your friend, for the presence dot). Called once per
-- board load with at most a handful of ids; no polling.

create or replace function public.get_players_details(p_user_ids text[])
returns table (
  user_id text,
  joined_at timestamptz,
  is_friend boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select nullif(trim(coalesce(auth.jwt() ->> 'sub', '')), '') as user_id
  ),
  ids as (
    select distinct unnest(coalesce(p_user_ids, '{}'::text[])) as user_id
    limit 10
  )
  select
    p.user_id,
    p.created_at as joined_at,
    (me.user_id is not null and p.user_id <> me.user_id and public._friendship_exists(me.user_id, p.user_id)) as is_friend
  from ids
  join public.profiles p on p.user_id = ids.user_id
  cross join me
  where coalesce(p.is_banned, false) = false
    and (
      me.user_id is null
      or not exists (
        select 1 from public.user_blocks ub
        where ub.blocker_id = p.user_id and ub.blocked_id = me.user_id
      )
    );
$$;

revoke all on function public.get_players_details(text[]) from public;
grant execute on function public.get_players_details(text[]) to anon, authenticated;
