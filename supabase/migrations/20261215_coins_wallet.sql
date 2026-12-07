-- Coins: 1 coin per letter typed correctly on the first try, credited when a test is saved.
-- Balance lives in user_wallets; every change is a row in coin_transactions (the marketplace
-- will add negative 'purchase' rows later). All writes go through security-definer functions.

-- 1) The client reports first-try correct letters with each saved test.
alter table public.typing_sessions
  add column if not exists first_try_correct_chars integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'typing_sessions_first_try_correct_chars_check'
  ) then
    alter table public.typing_sessions
      add constraint typing_sessions_first_try_correct_chars_check
      check (first_try_correct_chars is null or first_try_correct_chars >= 0);
  end if;
end $$;

-- 2) Wallet and ledger
create table if not exists public.user_wallets (
  user_id text primary key references public.profiles(user_id) on delete cascade,
  coins bigint not null default 0 check (coins >= 0),
  lifetime_earned bigint not null default 0 check (lifetime_earned >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.coin_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.profiles(user_id) on delete cascade,
  amount integer not null,
  kind text not null,
  session_id uuid references public.typing_sessions(id) on delete set null,
  balance_after bigint not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create unique index if not exists coin_transactions_test_reward_session_uidx
  on public.coin_transactions (session_id)
  where kind = 'test_reward';

create index if not exists coin_transactions_user_created_idx
  on public.coin_transactions (user_id, created_at desc);

alter table public.user_wallets enable row level security;
alter table public.coin_transactions enable row level security;

drop policy if exists user_wallets_select_own on public.user_wallets;
create policy user_wallets_select_own on public.user_wallets
  for select to authenticated
  using (user_id = (auth.jwt() ->> 'sub'));

drop policy if exists coin_transactions_select_own on public.coin_transactions;
create policy coin_transactions_select_own on public.coin_transactions
  for select to authenticated
  using (user_id = (auth.jwt() ->> 'sub'));

revoke all on table public.user_wallets from anon, authenticated;
revoke all on table public.coin_transactions from anon, authenticated;
grant select on table public.user_wallets to authenticated;
grant select on table public.coin_transactions to authenticated;
grant select, insert, update, delete on table public.user_wallets to service_role;
grant select, insert, update, delete on table public.coin_transactions to service_role;

-- 3) Award (idempotent per session). Failed tests still earn coins.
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
      'skipped', false,
      'duplicate', true,
      'coinsAwarded', v_existing.amount,
      'balance', coalesce(v_wallet.coins, 0),
      'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
    );
  end if;

  select * into v_session from public.typing_sessions where id = p_session_id;
  if not found then
    return jsonb_build_object('skipped', true, 'reason', 'session_not_found');
  end if;

  v_claimed := greatest(0, coalesce(v_session.first_try_correct_chars, 0));
  -- Plausibility caps: no faster than ~500 WPM, and (for passed tests, which report
  -- total_chars) no more than the characters typed. Failed tests are saved with
  -- total_chars = 0, so only the speed cap applies to them.
  v_coins := least(
    v_claimed,
    ceil(greatest(0, coalesce(v_session.duration_seconds, 0)) * 42.0)::integer
  );
  if not coalesce(v_session.failed, false) then
    v_coins := least(v_coins, greatest(0, coalesce(v_session.total_chars, 0)));
  end if;

  if v_coins <= 0 then
    select * into v_wallet from public.user_wallets where user_id = v_session.user_id;
    return jsonb_build_object(
      'skipped', false,
      'duplicate', false,
      'coinsAwarded', 0,
      'balance', coalesce(v_wallet.coins, 0),
      'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
    );
  end if;

  insert into public.user_wallets as w (user_id, coins, lifetime_earned, updated_at)
  values (v_session.user_id, v_coins, v_coins, now())
  on conflict (user_id) do update
    set coins = w.coins + excluded.coins,
        lifetime_earned = w.lifetime_earned + excluded.lifetime_earned,
        updated_at = now()
  returning * into v_wallet;

  insert into public.coin_transactions (user_id, amount, kind, session_id, balance_after, meta)
  values (
    v_session.user_id, v_coins, 'test_reward', p_session_id, v_wallet.coins,
    jsonb_build_object('claimed', v_claimed, 'capped', v_coins < v_claimed, 'failed', v_session.failed)
  );

  return jsonb_build_object(
    'skipped', false,
    'duplicate', false,
    'coinsAwarded', v_coins,
    'balance', v_wallet.coins,
    'lifetimeEarned', v_wallet.lifetime_earned
  );
end;
$$;

-- Trigger: never let a coin problem block saving the test.
create or replace function public.typing_sessions_award_coins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.award_session_coins(new.id);
  exception when others then
    raise warning 'award_session_coins failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists typing_sessions_award_coins on public.typing_sessions;
create trigger typing_sessions_award_coins
  after insert on public.typing_sessions
  for each row
  execute function public.typing_sessions_award_coins();

-- 4) Client RPCs
create or replace function public.get_session_coin_award(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.jwt() ->> 'sub';
  v_session_user text;
begin
  if p_session_id is null then
    return jsonb_build_object('skipped', true, 'reason', 'missing_session');
  end if;

  select user_id into v_session_user from public.typing_sessions where id = p_session_id;
  if v_session_user is null then
    return jsonb_build_object('skipped', true, 'reason', 'session_not_found');
  end if;

  if v_me is null or v_me <> v_session_user then
    return jsonb_build_object('skipped', true, 'reason', 'forbidden');
  end if;

  return public.award_session_coins(p_session_id);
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
  select * into v_wallet from public.user_wallets where user_id = v_me;
  return jsonb_build_object(
    'coins', coalesce(v_wallet.coins, 0),
    'lifetimeEarned', coalesce(v_wallet.lifetime_earned, 0)
  );
end;
$$;

revoke all on function public.award_session_coins(uuid) from public, anon, authenticated;
revoke all on function public.typing_sessions_award_coins() from public, anon, authenticated;
revoke all on function public.get_session_coin_award(uuid) from public, anon, authenticated;
revoke all on function public.get_my_wallet() from public, anon, authenticated;

grant execute on function public.award_session_coins(uuid) to service_role;
grant execute on function public.get_session_coin_award(uuid) to authenticated;
grant execute on function public.get_my_wallet() to authenticated;
