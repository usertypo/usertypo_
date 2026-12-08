-- Minigame rewards.
-- Tile Type pays 1 coin per tile typed (star laps, bonus round and crown laps)
-- and 1 XP per tile typed in the crown laps. The client claims a finished run
-- once; the server caps it so it cannot be farmed:
--   * one claim per run id (idempotent),
--   * at most 15 tiles per second of play (about 180 WPM),
--   * a run cannot claim more play time than has passed since the previous
--     claim (no overlapping runs from several tabs),
--   * XP goes through the same daily soft cap as typing tests.
-- XP from minigames does not touch streaks or qualifying tests.

create table if not exists public.minigame_runs (
  id uuid primary key,
  user_id text not null references public.profiles(user_id) on delete cascade,
  game text not null,
  level_id text,
  coin_tiles integer not null default 0 check (coin_tiles >= 0),
  xp_tiles integer not null default 0 check (xp_tiles >= 0),
  duration_seconds numeric not null default 0 check (duration_seconds >= 0),
  coins_awarded integer not null default 0 check (coins_awarded >= 0),
  xp_awarded integer not null default 0 check (xp_awarded >= 0),
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists minigame_runs_user_created_idx
  on public.minigame_runs (user_id, created_at desc);

alter table public.minigame_runs enable row level security;

drop policy if exists minigame_runs_select_own on public.minigame_runs;
create policy minigame_runs_select_own on public.minigame_runs
  for select to authenticated
  using (user_id = (auth.jwt() ->> 'sub'));

revoke all on table public.minigame_runs from anon, authenticated;
grant select on table public.minigame_runs to authenticated;
grant select, insert, update, delete on table public.minigame_runs to service_role;

create or replace function public.claim_minigame_rewards(
  p_run_id uuid,
  p_game text,
  p_level_id text,
  p_coin_tiles integer,
  p_xp_tiles integer,
  p_duration_seconds numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text := auth.jwt() ->> 'sub';
  v_existing public.minigame_runs%rowtype;
  v_wallet public.user_wallets%rowtype;
  v_prog public.user_progression%rowtype;
  v_last timestamptz;
  v_dur numeric;
  v_cap integer;
  v_coin_tiles integer;
  v_xp_tiles integer;
  v_coins integer := 0;
  v_xp integer := 0;
  v_today date := (timezone('utc', now()))::date;
  v_daily integer;
  v_level_before integer;
  v_total_after integer;
  v_level_info record;
  v_reward_coins integer := 0;
begin
  if v_user is null or v_user = '' then
    return jsonb_build_object('skipped', true, 'reason', 'guest');
  end if;
  if p_run_id is null then
    return jsonb_build_object('skipped', true, 'reason', 'missing_run');
  end if;
  if p_game is null or p_game not in ('tile-type') then
    return jsonb_build_object('skipped', true, 'reason', 'unknown_game');
  end if;
  if not exists (select 1 from public.profiles where user_id = v_user) then
    return jsonb_build_object('skipped', true, 'reason', 'no_profile');
  end if;

  -- One claim per user at a time, so the overlap check below is reliable.
  perform pg_advisory_xact_lock(hashtext('minigame_claim:' || v_user));

  select * into v_existing from public.minigame_runs where id = p_run_id;
  if found then
    if v_existing.user_id <> v_user then
      return jsonb_build_object('skipped', true, 'reason', 'not_yours');
    end if;
    select * into v_wallet from public.user_wallets where user_id = v_user;
    return jsonb_build_object(
      'skipped', false, 'duplicate', true,
      'coinsAwarded', v_existing.coins_awarded,
      'xpGained', v_existing.xp_awarded,
      'balance', coalesce(v_wallet.coins, 0)
    );
  end if;

  v_dur := least(greatest(coalesce(p_duration_seconds, 0), 0), 3600);
  select max(created_at) into v_last from public.minigame_runs where user_id = v_user;
  if v_last is not null then
    v_dur := least(v_dur, extract(epoch from (now() - v_last)) + 5);
  end if;

  v_cap := ceil(v_dur * 15)::integer;
  v_coin_tiles := least(greatest(coalesce(p_coin_tiles, 0), 0), v_cap);
  v_xp_tiles := least(greatest(coalesce(p_xp_tiles, 0), 0), v_coin_tiles);
  v_coins := v_coin_tiles;

  if v_coins > 0 then
    insert into public.user_wallets as w (user_id, coins, lifetime_earned, updated_at)
    values (v_user, v_coins, v_coins, now())
    on conflict (user_id) do update
      set coins = w.coins + excluded.coins,
          lifetime_earned = w.lifetime_earned + excluded.lifetime_earned,
          updated_at = now()
    returning * into v_wallet;

    insert into public.coin_transactions (user_id, amount, kind, balance_after, meta)
    values (
      v_user, v_coins, 'minigame_reward', v_wallet.coins,
      jsonb_build_object('runId', p_run_id, 'game', p_game, 'level', p_level_id,
        'claimed', p_coin_tiles, 'capped', v_coin_tiles < coalesce(p_coin_tiles, 0))
    );
  else
    select * into v_wallet from public.user_wallets where user_id = v_user;
  end if;

  v_prog := public.ensure_user_progression(v_user);
  v_level_before := v_prog.level;
  v_total_after := v_prog.total_xp;

  if v_xp_tiles > 0 then
    v_daily := case when v_prog.daily_xp_date is distinct from v_today then 0 else v_prog.daily_xp end;
    v_xp := public.apply_daily_xp_soft_cap(v_daily, v_xp_tiles);
    v_total_after := v_prog.total_xp + v_xp;
    select * into v_level_info
    from public.compute_progress_level(v_total_after, v_prog.qualifying_tests, v_prog.level2_xp_base);

    if v_level_info.level > v_level_before then
      begin
        v_reward_coins := public.grant_level_rewards(v_user, v_level_before, v_level_info.level, null);
      exception when others then
        v_reward_coins := 0;
      end;
    end if;

    update public.user_progression
    set total_xp = v_total_after,
        level = v_level_info.level,
        xp_into_level = v_level_info.xp_into_level,
        daily_xp = v_daily + v_xp,
        daily_xp_date = v_today,
        updated_at = now()
    where user_id = v_user
    returning * into v_prog;

    select * into v_wallet from public.user_wallets where user_id = v_user;
  end if;

  insert into public.minigame_runs (
    id, user_id, game, level_id, coin_tiles, xp_tiles, duration_seconds,
    coins_awarded, xp_awarded, meta
  ) values (
    p_run_id, v_user, p_game, left(p_level_id, 64), v_coin_tiles, v_xp_tiles, v_dur,
    v_coins, v_xp,
    jsonb_build_object('claimedCoinTiles', p_coin_tiles, 'claimedXpTiles', p_xp_tiles,
      'claimedSeconds', p_duration_seconds, 'levelRewardCoins', v_reward_coins)
  );

  return jsonb_build_object(
    'skipped', false,
    'duplicate', false,
    'coinsAwarded', v_coins,
    'xpGained', v_xp,
    'balance', coalesce(v_wallet.coins, 0),
    'leveledUp', v_prog.level > v_level_before,
    'levelBefore', v_level_before,
    'newLevel', v_prog.level,
    'levelRewardCoins', v_reward_coins
  );
end;
$$;

revoke all on function public.claim_minigame_rewards(uuid, text, text, integer, integer, numeric) from public, anon;
grant execute on function public.claim_minigame_rewards(uuid, text, text, integer, integer, numeric) to authenticated;
