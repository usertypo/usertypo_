-- Level rewards v2 + "First 100" badge earned at level 2.
--
-- Coins for reaching a level: 500 for levels 2..11 (finishing levels 1..10), then 1000 per
-- level. This replaces the level_rewards table (it only ever held level 2 = 500).
--
-- The automatic signup badges (first_100, then first_1k) are no longer given on sign-up.
-- They go to the first players to reach level 2 (finish level 1). Auto badges held by
-- players still under level 2 are removed, which frees their slots. Manual grants are
-- never touched.

create or replace function public.level_reward_coins(p_level integer)
returns integer
language sql
immutable
as $$
  select case
    when p_level is null or p_level < 2 then 0
    when p_level <= 11 then 500
    else 1000
  end;
$$;

-- The next free signup-badge tier for a player (first_100, then first_1k), once.
create or replace function public.grant_level_two_badge(p_user_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_taken integer;
  v_badge text;
begin
  if p_user_id is null or trim(p_user_id) = '' or p_user_id like 'guest_%' then
    return null;
  end if;

  -- Serialize so slot counts stay exact.
  perform pg_advisory_xact_lock(hashtext('usertypo_signup_badges'));

  if exists (
    select 1 from public.user_badges ub
    where ub.user_id = p_user_id and ub.badge in ('first_100', 'first_1k')
  ) then
    return null;
  end if;

  select count(*) into v_taken
  from public.user_badges ub
  where ub.source = 'auto' and ub.badge in ('first_100', 'first_1k');

  if v_taken < 100 then
    v_badge := 'first_100';
  elsif v_taken < 1000 then
    v_badge := 'first_1k';
  else
    return null;
  end if;

  insert into public.user_badges (user_id, badge, source)
  values (p_user_id, v_badge, 'auto')
  on conflict (user_id, badge) do nothing;
  return v_badge;
end;
$$;

-- Grants the coins for every level in (p_from, p_to], once per level per user, and the
-- signup badge when the range crosses level 2. Returns coins granted.
create or replace function public.grant_level_rewards(p_user_id text, p_from integer, p_to integer, p_session_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level integer;
  v_coins integer;
  v_wallet public.user_wallets;
  v_total integer := 0;
begin
  if p_user_id is null or coalesce(p_to, 0) <= coalesce(p_from, 0) then
    return 0;
  end if;

  if coalesce(p_from, 0) < 2 and p_to >= 2 then
    perform public.grant_level_two_badge(p_user_id);
  end if;

  for v_level in select generate_series(greatest(2, coalesce(p_from, 0) + 1), p_to) loop
    v_coins := public.level_reward_coins(v_level);
    if v_coins <= 0 then
      continue;
    end if;
    if exists (
      select 1 from public.coin_transactions ct
      where ct.user_id = p_user_id and ct.kind = 'level_reward' and ct.meta ->> 'level' = v_level::text
    ) then
      continue;
    end if;
    perform public.ensure_user_wallet(p_user_id);
    update public.user_wallets
      set coins = coins + v_coins, updated_at = now()
      where user_id = p_user_id
      returning * into v_wallet;
    insert into public.coin_transactions (user_id, amount, kind, session_id, balance_after, meta)
    values (p_user_id, v_coins, 'level_reward', p_session_id, v_wallet.coins,
            jsonb_build_object('level', v_level));
    v_total := v_total + v_coins;
  end loop;
  return v_total;
end;
$$;

drop table if exists public.level_rewards;

-- No more badge on sign-up.
drop trigger if exists profiles_grant_signup_badge on public.profiles;
drop function if exists public._grant_signup_badge();

-- Auto signup badges held by players under level 2 are removed.
delete from public.user_badges ub
where ub.source = 'auto'
  and ub.badge in ('first_100', 'first_1k')
  and coalesce((select up.level from public.user_progression up where up.user_id = ub.user_id), 1) < 2;

-- Players already on level 2+ get the badge (if a slot is free, oldest account first)
-- and the coins for every level they have already reached.
do $$
declare
  r record;
begin
  for r in
    select up.user_id, up.level
    from public.user_progression up
    join public.profiles p on p.user_id = up.user_id
    where up.level >= 2
    order by p.created_at asc, up.user_id asc
  loop
    perform public.grant_level_two_badge(r.user_id);
    perform public.grant_level_rewards(r.user_id, 1, r.level, null);
  end loop;
end;
$$;

revoke all on function public.level_reward_coins(integer) from public, anon, authenticated;
revoke all on function public.grant_level_two_badge(text) from public, anon, authenticated;
revoke all on function public.grant_level_rewards(text, integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.level_reward_coins(integer) to service_role;
grant execute on function public.grant_level_two_badge(text) to service_role;
grant execute on function public.grant_level_rewards(text, integer, integer, uuid) to service_role;
