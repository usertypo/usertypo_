-- Tournaments: while a player sits in a paid tournament's waiting room, the entry is
-- locked in their wallet. Locked coins can't be staked anywhere else; the rest stay
-- spendable. When the bracket is set the lock turns into a normal stake (match_stakes).
--
-- lock_key names one tournament, e.g. 'tournament:<id>'. Only the multiplayer worker
-- (service_role) changes locks. Locks older than 3 hours are ignored and cleaned up
-- (a waiting room closes after 15 idle minutes, so a lock that old belongs to a lost room).

create table if not exists public.coin_locks (
  lock_key    text not null,
  user_id     text not null,
  amount      integer not null check (amount > 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (lock_key, user_id)
);

create index if not exists coin_locks_user_idx on public.coin_locks (user_id);

alter table public.coin_locks enable row level security;
drop policy if exists coin_locks_select_own on public.coin_locks;
create policy coin_locks_select_own on public.coin_locks
  for select to authenticated using (user_id = (auth.jwt() ->> 'sub'));
revoke all on public.coin_locks from public, anon, authenticated;
grant select on public.coin_locks to authenticated;
grant all on public.coin_locks to service_role;

-- Coins a player has locked, not counting p_except_key.
create or replace function public.coins_locked(p_user_id text, p_except_key text default null)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(amount), 0)::integer
    from public.coin_locks
   where user_id = p_user_id
     and (p_except_key is null or lock_key <> p_except_key)
     and updated_at > now() - interval '3 hours'
$$;

-- Lock (or change) a player's entry for p_lock_key.
-- Returns {ok, balance, locked} or {ok:false, reason:'level'|'insufficient'|'no_wallet'|'bad_amount'}.
create or replace function public.lock_set(p_lock_key text, p_user_id text, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_level integer;
  v_other integer;
begin
  if p_amount is null or p_amount <= 0 or p_lock_key is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;
  select level into v_level from public.user_progression where user_id = p_user_id;
  if coalesce(v_level, 1) < public.paid_match_min_level() then
    return jsonb_build_object('ok', false, 'reason', 'level');
  end if;
  v_wallet := public.ensure_user_wallet(p_user_id);
  if v_wallet.user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_wallet');
  end if;
  -- Serialize lock changes per player.
  perform 1 from public.user_wallets where user_id = p_user_id for update;
  select * into v_wallet from public.user_wallets where user_id = p_user_id;
  v_other := public.coins_locked(p_user_id, p_lock_key);
  if coalesce(v_wallet.coins, 0) - v_other < p_amount then
    return jsonb_build_object('ok', false, 'reason', 'insufficient', 'balance', coalesce(v_wallet.coins, 0),
                              'locked', v_other);
  end if;
  insert into public.coin_locks (lock_key, user_id, amount) values (p_lock_key, p_user_id, p_amount)
  on conflict (lock_key, user_id) do update set amount = excluded.amount, updated_at = now();
  return jsonb_build_object('ok', true, 'balance', v_wallet.coins, 'locked', v_other + p_amount);
end;
$$;

create or replace function public.lock_release(p_lock_key text, p_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.coin_locks where lock_key = p_lock_key and user_id = p_user_id;
  return jsonb_build_object('ok', true, 'locked', public.coins_locked(p_user_id));
end;
$$;

create or replace function public.lock_release_all(p_lock_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  delete from public.coin_locks where lock_key = p_lock_key;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'released', n);
end;
$$;

-- Keep a waiting room's locks fresh (called while the room is active).
create or replace function public.lock_touch(p_lock_key text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.coin_locks set updated_at = now() where lock_key = p_lock_key
$$;

-- Bracket set: the lock becomes a held stake for p_match_key (same amount).
create or replace function public.lock_to_stake(p_lock_key text, p_user_id text, p_match_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amount integer;
begin
  select amount into v_amount from public.coin_locks where lock_key = p_lock_key and user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_lock');
  end if;
  delete from public.coin_locks where lock_key = p_lock_key and user_id = p_user_id;
  return public.stake_hold(p_match_key, p_user_id, v_amount);
end;
$$;

-- stake_hold now leaves locked coins alone.
create or replace function public.stake_hold(p_match_key text, p_user_id text, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_level integer;
  v_existing public.match_stakes%rowtype;
  v_locked integer;
begin
  if p_amount is null or p_amount <= 0 or p_match_key is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;

  select * into v_existing from public.match_stakes where match_key = p_match_key and user_id = p_user_id;
  if found and v_existing.status <> 'refunded' then
    select * into v_wallet from public.user_wallets where user_id = p_user_id;
    return jsonb_build_object('ok', v_existing.status = 'held', 'reason', case when v_existing.status = 'held' then null else 'already_' || v_existing.status end,
                              'balance', coalesce(v_wallet.coins, 0), 'already', true);
  end if;

  select level into v_level from public.user_progression where user_id = p_user_id;
  if coalesce(v_level, 1) < public.paid_match_min_level() then
    return jsonb_build_object('ok', false, 'reason', 'level');
  end if;

  v_wallet := public.ensure_user_wallet(p_user_id);
  if v_wallet.user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_wallet');
  end if;

  perform 1 from public.user_wallets where user_id = p_user_id for update;
  v_locked := public.coins_locked(p_user_id);

  update public.user_wallets
     set coins = coins - p_amount, updated_at = now()
   where user_id = p_user_id and coins - v_locked >= p_amount
  returning * into v_wallet;
  if not found then
    select * into v_wallet from public.user_wallets where user_id = p_user_id;
    return jsonb_build_object('ok', false, 'reason', 'insufficient', 'balance', coalesce(v_wallet.coins, 0));
  end if;

  insert into public.match_stakes (match_key, user_id, amount) values (p_match_key, p_user_id, p_amount)
  on conflict (match_key, user_id) do update
     set amount = excluded.amount, status = 'held', payout = 0, created_at = now(), settled_at = null;
  insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
  values (p_user_id, -p_amount, 'stake', v_wallet.coins, jsonb_build_object('match', p_match_key));

  return jsonb_build_object('ok', true, 'balance', v_wallet.coins);
end;
$$;

-- Tournaments run longer than a duel: their stakes are only treated as stale after 6 hours.
create or replace function public.stake_refund_stale(p_user_id text default null, p_minutes integer default 60)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  n integer := 0;
begin
  delete from public.coin_locks
   where updated_at < now() - interval '3 hours'
     and (p_user_id is null or user_id = p_user_id);
  for r in
    select match_key, user_id from public.match_stakes
     where status = 'held'
       and created_at < now() - case when match_key like 'tournament:%'
                                     then interval '6 hours'
                                     else make_interval(mins => greatest(10, p_minutes)) end
       and (p_user_id is null or user_id = p_user_id)
  loop
    perform public.stake_refund(r.match_key, r.user_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Balance + level + locked coins for the worker's eligibility checks.
create or replace function public.paid_match_status(p_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_level integer;
  v_locked integer;
begin
  perform public.stake_refund_stale(p_user_id, 60);
  v_wallet := public.ensure_user_wallet(p_user_id);
  select level into v_level from public.user_progression where user_id = p_user_id;
  v_locked := public.coins_locked(p_user_id);
  -- coins = spendable (locked coins left out); locked reported separately.
  return jsonb_build_object('coins', greatest(0, coalesce(v_wallet.coins, 0) - v_locked), 'locked', v_locked,
                            'level', coalesce(v_level, 1), 'minLevel', public.paid_match_min_level());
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
    return jsonb_build_object('coins', 0, 'lifetimeEarned', 0, 'locked', 0);
  end if;
  perform public.stake_refund_stale(v_me, 60);
  v_wallet := public.ensure_user_wallet(v_me);
  return jsonb_build_object(
    'coins', coalesce(v_wallet.coins, 0),
    'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0),
    'locked', public.coins_locked(v_me)
  );
end;
$$;

revoke all on function public.coins_locked(text, text) from public, anon, authenticated;
revoke all on function public.lock_set(text, text, integer) from public, anon, authenticated;
revoke all on function public.lock_release(text, text) from public, anon, authenticated;
revoke all on function public.lock_release_all(text) from public, anon, authenticated;
revoke all on function public.lock_touch(text) from public, anon, authenticated;
revoke all on function public.lock_to_stake(text, text, text) from public, anon, authenticated;
grant execute on function public.coins_locked(text, text) to service_role;
grant execute on function public.lock_set(text, text, integer) to service_role;
grant execute on function public.lock_release(text, text) to service_role;
grant execute on function public.lock_release_all(text) to service_role;
grant execute on function public.lock_touch(text) to service_role;
grant execute on function public.lock_to_stake(text, text, text) to service_role;
grant execute on function public.get_my_wallet() to authenticated;
