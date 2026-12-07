-- Paid duels and rooms: players stake coins, the server holds them, then pays them out
-- or refunds them. Only the multiplayer worker (service_role) can call these.
--
-- One row per (match_key, user_id). match_key names one paid round, e.g.
-- 'duel:<roomId>:<round>' or 'room:<roomId>:<round>'. Every change is idempotent: a
-- retried hold, refund or settle never moves coins twice.
--
-- Ledger kinds: 'stake' (negative), 'stake_refund' (positive), 'stake_win' (positive).
-- The house fee is whatever the server does not pay out (it simply leaves the economy).

create table if not exists public.match_stakes (
  match_key   text not null,
  user_id     text not null,
  amount      integer not null check (amount > 0),
  status      text not null default 'held' check (status in ('held', 'refunded', 'settled')),
  payout      integer not null default 0 check (payout >= 0),
  created_at  timestamptz not null default now(),
  settled_at  timestamptz,
  primary key (match_key, user_id)
);

create index if not exists match_stakes_held_idx on public.match_stakes (user_id, created_at) where status = 'held';

alter table public.match_stakes enable row level security;
drop policy if exists match_stakes_select_own on public.match_stakes;
create policy match_stakes_select_own on public.match_stakes
  for select to authenticated using (user_id = (auth.jwt() ->> 'sub'));
revoke all on public.match_stakes from public, anon, authenticated;
grant select on public.match_stakes to authenticated;
grant all on public.match_stakes to service_role;

-- Minimum level for paid matches: level 3 (finished level 2).
create or replace function public.paid_match_min_level()
returns integer
language sql
immutable
as $$ select 3 $$;

-- Take p_amount from the player and hold it for p_match_key.
-- Returns {ok, balance} or {ok:false, reason:'level'|'insufficient'|'no_wallet'|'bad_amount'}.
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
begin
  if p_amount is null or p_amount <= 0 or p_match_key is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;

  -- A stake refunded earlier in the same round (player left, then came back) can be held again.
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

  update public.user_wallets
     set coins = coins - p_amount, updated_at = now()
   where user_id = p_user_id and coins >= p_amount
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

-- Give a held stake back. No-op unless it is still held.
create or replace function public.stake_refund(p_match_key text, p_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stake public.match_stakes%rowtype;
  v_wallet public.user_wallets%rowtype;
begin
  update public.match_stakes
     set status = 'refunded', settled_at = now()
   where match_key = p_match_key and user_id = p_user_id and status = 'held'
  returning * into v_stake;
  if not found then
    return jsonb_build_object('ok', true, 'refunded', 0);
  end if;

  update public.user_wallets
     set coins = coins + v_stake.amount, updated_at = now()
   where user_id = p_user_id
  returning * into v_wallet;
  insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
  values (p_user_id, v_stake.amount, 'stake_refund', coalesce(v_wallet.coins, 0), jsonb_build_object('match', p_match_key));

  return jsonb_build_object('ok', true, 'refunded', v_stake.amount, 'balance', coalesce(v_wallet.coins, 0));
end;
$$;

-- Refund every held stake of a match (round cancelled, room closed, ...).
create or replace function public.stake_refund_all(p_match_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_out jsonb := '{}'::jsonb;
  v_res jsonb;
begin
  for r in select user_id from public.match_stakes where match_key = p_match_key and status = 'held' loop
    v_res := public.stake_refund(p_match_key, r.user_id);
    v_out := v_out || jsonb_build_object(r.user_id, v_res -> 'refunded');
  end loop;
  return jsonb_build_object('ok', true, 'refunded', v_out);
end;
$$;

-- Settle a match. p_payouts = {"<user_id>": <coins>, ...} for winners (stakers only).
-- p_refunds = ["<user_id>", ...] gets their own stake back (e.g. inactive players).
-- Everyone else who staked loses their stake. Payouts can never exceed the coins held.
create or replace function public.stake_settle(p_match_key text, p_payouts jsonb, p_refunds jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_held bigint;
  v_refund_total bigint;
  v_pay_total bigint := 0;
  r record;
  v_amount integer;
  v_wallet public.user_wallets%rowtype;
  v_paid jsonb := '{}'::jsonb;
begin
  perform 1 from public.match_stakes where match_key = p_match_key and status = 'held' for update;
  select coalesce(sum(amount), 0) into v_held from public.match_stakes where match_key = p_match_key and status = 'held';
  if v_held = 0 then
    return jsonb_build_object('ok', true, 'settled', false);
  end if;

  -- Refunds first.
  if jsonb_typeof(p_refunds) = 'array' then
    for r in select value #>> '{}' as uid from jsonb_array_elements(p_refunds) loop
      perform public.stake_refund(p_match_key, r.uid);
    end loop;
  end if;
  select coalesce(sum(amount), 0) into v_held from public.match_stakes where match_key = p_match_key and status = 'held';

  if jsonb_typeof(p_payouts) = 'object' then
    select coalesce(sum(greatest(0, (value #>> '{}')::bigint)), 0) into v_pay_total
      from jsonb_each(p_payouts)
     where exists (select 1 from public.match_stakes s where s.match_key = p_match_key and s.user_id = key and s.status = 'held');
  end if;
  if v_pay_total > v_held then
    raise exception 'payout % exceeds held %', v_pay_total, v_held;
  end if;

  for r in select user_id from public.match_stakes where match_key = p_match_key and status = 'held' loop
    v_amount := greatest(0, coalesce((p_payouts ->> r.user_id)::integer, 0));
    update public.match_stakes set status = 'settled', payout = v_amount, settled_at = now()
     where match_key = p_match_key and user_id = r.user_id;
    if v_amount > 0 then
      update public.user_wallets
         set coins = coins + v_amount,
             lifetime_earned = lifetime_earned + v_amount,
             updated_at = now()
       where user_id = r.user_id
      returning * into v_wallet;
      insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
      values (r.user_id, v_amount, 'stake_win', coalesce(v_wallet.coins, 0), jsonb_build_object('match', p_match_key));
      v_paid := v_paid || jsonb_build_object(r.user_id, v_amount);
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'settled', true, 'paid', v_paid, 'pot', v_held);
end;
$$;

-- Safety net: holds that were never settled (server crash, lost room) are refunded.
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
  for r in
    select match_key, user_id from public.match_stakes
     where status = 'held'
       and created_at < now() - make_interval(mins => greatest(10, p_minutes))
       and (p_user_id is null or user_id = p_user_id)
  loop
    perform public.stake_refund(r.match_key, r.user_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Balance + level for the worker's eligibility checks (no coins move).
create or replace function public.paid_match_status(p_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_level integer;
begin
  perform public.stake_refund_stale(p_user_id, 60);
  v_wallet := public.ensure_user_wallet(p_user_id);
  select level into v_level from public.user_progression where user_id = p_user_id;
  return jsonb_build_object('coins', coalesce(v_wallet.coins, 0), 'level', coalesce(v_level, 1),
                            'minLevel', public.paid_match_min_level());
end;
$$;

-- Reading your wallet also returns any stake stuck for over an hour.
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
  perform public.stake_refund_stale(v_me, 60);
  v_wallet := public.ensure_user_wallet(v_me);
  return jsonb_build_object(
    'coins', coalesce(v_wallet.coins, 0),
    'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
  );
end;
$$;

revoke all on function public.stake_hold(text, text, integer) from public, anon, authenticated;
revoke all on function public.stake_refund(text, text) from public, anon, authenticated;
revoke all on function public.stake_refund_all(text) from public, anon, authenticated;
revoke all on function public.stake_settle(text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.stake_refund_stale(text, integer) from public, anon, authenticated;
revoke all on function public.paid_match_status(text) from public, anon, authenticated;
grant execute on function public.stake_hold(text, text, integer) to service_role;
grant execute on function public.stake_refund(text, text) to service_role;
grant execute on function public.stake_refund_all(text) to service_role;
grant execute on function public.stake_settle(text, jsonb, jsonb) to service_role;
grant execute on function public.stake_refund_stale(text, integer) to service_role;
grant execute on function public.paid_match_status(text) to service_role;
grant execute on function public.paid_match_min_level() to service_role, authenticated;
grant execute on function public.get_my_wallet() to authenticated;
