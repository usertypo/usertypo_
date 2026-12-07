-- Every signed-in user starts with 500 coins. The wallet (and a 'starter_bonus' ledger row)
-- is created the first time it is needed: on the first wallet read or the first coin award.
-- The bonus does not count toward lifetime_earned (that tracks coins earned by typing).

create or replace function public.ensure_user_wallet(p_user_id text)
returns public.user_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_starter constant integer := 500;
begin
  if p_user_id is null or trim(p_user_id) = '' then
    return null;
  end if;

  select * into v_wallet from public.user_wallets where user_id = p_user_id;
  if found then
    return v_wallet;
  end if;

  if not exists (select 1 from public.profiles where user_id = p_user_id) then
    return null;
  end if;

  insert into public.user_wallets (user_id, coins, lifetime_earned, updated_at)
  values (p_user_id, v_starter, 0, now())
  on conflict (user_id) do nothing
  returning * into v_wallet;

  if v_wallet.user_id is not null then
    insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
    values (p_user_id, v_starter, 'starter_bonus', v_starter, '{}'::jsonb);
  else
    select * into v_wallet from public.user_wallets where user_id = p_user_id;
  end if;

  return v_wallet;
end;
$$;

create unique index if not exists coin_transactions_starter_bonus_user_uidx
  on public.coin_transactions (user_id)
  where kind = 'starter_bonus';

create or replace function public.award_session_coins(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.typing_sessions%rowtype;
  v_existing public.coin_transactions%rowtype;
  v_wallet public.user_wallets%rowtype;
  v_claimed integer;
  v_coins integer;
begin
  if p_session_id is null then
    return jsonb_build_object('skipped', true, 'reason', 'missing_session');
  end if;

  select * into v_existing
  from public.coin_transactions
  where session_id = p_session_id and kind = 'test_reward';

  if found then
    select * into v_wallet from public.user_wallets where user_id = v_existing.user_id;
    return jsonb_build_object(
      'skipped', false, 'duplicate', true,
      'coinsAwarded', v_existing.amount,
      'balance', coalesce(v_wallet.coins, 0),
      'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
    );
  end if;

  select * into v_session from public.typing_sessions where id = p_session_id;
  if not found then
    return jsonb_build_object('skipped', true, 'reason', 'session_not_found');
  end if;

  v_wallet := public.ensure_user_wallet(v_session.user_id);
  if v_wallet.user_id is null then
    return jsonb_build_object('skipped', true, 'reason', 'no_profile');
  end if;

  v_claimed := greatest(0, coalesce(v_session.first_try_correct_chars, 0));
  -- Plausibility caps: no faster than ~500 WPM, and (for passed tests, which report
  -- total_chars) no more than the characters typed.
  v_coins := least(
    v_claimed,
    ceil(greatest(0, coalesce(v_session.duration_seconds, 0)) * 42.0)::integer
  );
  if not coalesce(v_session.failed, false) then
    v_coins := least(v_coins, greatest(0, coalesce(v_session.total_chars, 0)));
  end if;

  if v_coins <= 0 then
    return jsonb_build_object(
      'skipped', false, 'duplicate', false, 'coinsAwarded', 0,
      'balance', v_wallet.coins, 'lifetimeEarned', v_wallet.lifetime_earned
    );
  end if;

  update public.user_wallets
  set coins = coins + v_coins,
      lifetime_earned = lifetime_earned + v_coins,
      updated_at = now()
  where user_id = v_session.user_id
  returning * into v_wallet;

  insert into public.coin_transactions (user_id, amount, kind, session_id, balance_after, meta)
  values (
    v_session.user_id, v_coins, 'test_reward', p_session_id, v_wallet.coins,
    jsonb_build_object('claimed', v_claimed, 'capped', v_coins < v_claimed, 'failed', v_session.failed)
  );

  return jsonb_build_object(
    'skipped', false, 'duplicate', false,
    'coinsAwarded', v_coins,
    'balance', v_wallet.coins,
    'lifetimeEarned', v_wallet.lifetime_earned
  );
end;
$$;

create or replace function public.get_my_wallet()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.jwt() ->> 'sub';
  v_wallet public.user_wallets%rowtype;
begin
  if v_me is null or trim(v_me) = '' then
    return jsonb_build_object('coins', 0, 'lifetimeEarned', 0);
  end if;
  v_wallet := public.ensure_user_wallet(v_me);
  return jsonb_build_object(
    'coins', coalesce(v_wallet.coins, 0),
    'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
  );
end;
$$;

-- Wallets created before this change get the starter bonus too.
with missing as (
  select w.user_id
  from public.user_wallets w
  where not exists (
    select 1 from public.coin_transactions t
    where t.user_id = w.user_id and t.kind = 'starter_bonus'
  )
), bumped as (
  update public.user_wallets w
  set coins = w.coins + 500, updated_at = now()
  from missing m
  where w.user_id = m.user_id
  returning w.user_id, w.coins
)
insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
select b.user_id, 500, 'starter_bonus', b.coins, '{"backfill": true}'::jsonb
from bumped b;

revoke all on function public.ensure_user_wallet(text) from public, anon, authenticated;
revoke all on function public.award_session_coins(uuid) from public, anon, authenticated;
revoke all on function public.get_my_wallet() from public, anon, authenticated;
grant execute on function public.ensure_user_wallet(text) to service_role;
grant execute on function public.award_session_coins(uuid) to service_role;
grant execute on function public.get_my_wallet() to authenticated;
