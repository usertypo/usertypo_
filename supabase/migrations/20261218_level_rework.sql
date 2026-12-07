-- Level rework
--   Level 1 -> 2 happens exactly on the 5th passed (non-failed) test, whatever the speed.
--     While on level 1, xp_into_level holds the passed-test count and
--     xp_needed_for_level(1) = 5, so every existing "xp_into / needed" ring shows tests / 5.
--   From level 2 on, levels come from XP earned since reaching level 2 (level2_xp_base),
--     with a curve ~1.5x faster than before: 2/3 x 500 x L^1.45.
--   Level rewards: coins granted once per level per user (level 2: 500 coins).
--   Existing players: passed tests are counted; those with 5+ start level 2 at base 0
--     (all their XP counts), and players already on level 2+ get the level rewards.

alter table public.user_progression
  add column if not exists qualifying_tests integer not null default 0,
  add column if not exists level2_xp_base integer;

create or replace function public.xp_needed_for_level(p_level integer)
returns integer
language sql
immutable
as $$
  select case
    when coalesce(p_level, 1) <= 1 then 5
    else greatest(1, floor(500 * power(p_level::numeric, 1.45) * 2 / 3)::integer)
  end;
$$;

-- Level and progress from XP earned since reaching level 2 (the input is that XP, not the total).
create or replace function public.compute_level_from_total_xp(p_total_xp integer)
returns table(level integer, xp_into_level integer, xp_to_next integer)
language plpgsql
immutable
as $$
declare
  v_level integer := 2;
  v_remaining integer := greatest(coalesce(p_total_xp, 0), 0);
  v_need integer;
begin
  loop
    v_need := public.xp_needed_for_level(v_level);
    exit when v_remaining < v_need;
    v_remaining := v_remaining - v_need;
    v_level := v_level + 1;
    exit when v_level > 10000;
  end loop;
  level := v_level;
  xp_into_level := v_remaining;
  xp_to_next := public.xp_needed_for_level(v_level);
  return next;
end;
$$;

-- Level 1 while fewer than 5 passed tests (progress = tests / 5), then XP since level 2.
create or replace function public.compute_progress_level(p_total_xp integer, p_tests integer, p_base integer)
returns table(level integer, xp_into_level integer, xp_to_next integer)
language plpgsql
immutable
as $$
begin
  if coalesce(p_tests, 0) < 5 or p_base is null then
    level := 1;
    xp_into_level := least(greatest(coalesce(p_tests, 0), 0), 4);
    xp_to_next := 5;
    return next;
    return;
  end if;
  return query select * from public.compute_level_from_total_xp(greatest(coalesce(p_total_xp, 0) - p_base, 0));
end;
$$;

create table if not exists public.level_rewards (
  level integer primary key check (level >= 2),
  coins integer not null default 0 check (coins >= 0)
);
alter table public.level_rewards enable row level security;
insert into public.level_rewards (level, coins) values (2, 500)
on conflict (level) do update set coins = excluded.coins;

create unique index if not exists coin_transactions_level_reward_once
  on public.coin_transactions (user_id, ((meta ->> 'level')))
  where kind = 'level_reward';

-- Grants the coins for every level in (p_from, p_to], once per level per user. Returns coins granted.
create or replace function public.grant_level_rewards(p_user_id text, p_from integer, p_to integer, p_session_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reward record;
  v_wallet public.user_wallets;
  v_total integer := 0;
begin
  if p_user_id is null or coalesce(p_to, 0) <= coalesce(p_from, 0) then
    return 0;
  end if;
  for v_reward in
    select lr.level, lr.coins from public.level_rewards lr
    where lr.level > coalesce(p_from, 0) and lr.level <= p_to and lr.coins > 0
    order by lr.level
  loop
    if exists (
      select 1 from public.coin_transactions ct
      where ct.user_id = p_user_id and ct.kind = 'level_reward' and ct.meta ->> 'level' = v_reward.level::text
    ) then
      continue;
    end if;
    perform public.ensure_user_wallet(p_user_id);
    update public.user_wallets
      set coins = coins + v_reward.coins, updated_at = now()
      where user_id = p_user_id
      returning * into v_wallet;
    insert into public.coin_transactions (user_id, amount, kind, session_id, balance_after, meta)
    values (p_user_id, v_reward.coins, 'level_reward', p_session_id, v_wallet.coins,
            jsonb_build_object('level', v_reward.level));
    v_total := v_total + v_reward.coins;
  end loop;
  return v_total;
end;
$$;

create or replace function public.award_session_xp(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.typing_sessions%rowtype;
  v_prog public.user_progression%rowtype;
  v_existing public.xp_events%rowtype;
  v_play_date date;
  v_claimed integer;
  v_letters integer;
  v_is_pb boolean := false;
  v_avg_wpm numeric;
  v_sample_count integer := 0;
  v_b_pb numeric := 0;
  v_b_acc numeric := 0;
  v_b_avg numeric := 0;
  v_b_streak numeric := 0;
  v_b_mod numeric := 0;
  v_mult numeric := 1;
  v_raw integer := 0;
  v_awarded integer := 0;
  v_new_streak integer;
  v_last_play date;
  v_level_before integer;
  v_total_before integer;
  v_total_after integer;
  v_level_after integer;
  v_xp_into integer;
  v_xp_to_next integer;
  v_leveled_up boolean := false;
  v_daily_xp integer;
  v_reason jsonb;
  v_level_info record;
  v_tests integer;
  v_base integer;
  v_reward_coins integer := 0;
begin
  if p_session_id is null then
    return jsonb_build_object('skipped', true, 'reason', 'missing_session');
  end if;

  select * into v_existing from public.xp_events where session_id = p_session_id;
  if found then
    select * into v_prog from public.user_progression where user_id = v_existing.user_id;
    return jsonb_build_object(
      'skipped', false,
      'duplicate', true,
      'xpGained', v_existing.xp_awarded,
      'leveledUp', v_existing.leveled_up,
      'levelBefore', v_existing.level_before,
      'newLevel', v_existing.level_after,
      'totalXp', coalesce(v_prog.total_xp, 0),
      'xpIntoLevel', coalesce(v_prog.xp_into_level, 0),
      'xpToNext', public.xp_needed_for_level(coalesce(v_prog.level, 1)),
      'streak', v_existing.streak_after,
      'longestStreak', coalesce(v_prog.longest_streak, 0),
      'title', public.level_title(coalesce(v_prog.level, 1)),
      'percentToNext', case
        when public.xp_needed_for_level(coalesce(v_prog.level, 1)) > 0
          then round((coalesce(v_prog.xp_into_level, 0)::numeric / public.xp_needed_for_level(coalesce(v_prog.level, 1))) * 1000) / 10
        else 0
      end,
      'levelRewardCoins', coalesce((v_existing.reason ->> 'levelRewardCoins')::integer, 0),
      'reason', v_existing.reason
    );
  end if;

  select * into v_session from public.typing_sessions where id = p_session_id;
  if not found then
    return jsonb_build_object('skipped', true, 'reason', 'session_not_found');
  end if;

  if not v_session.failed and coalesce(v_session.wpm, 0) <= 0 then
    return jsonb_build_object('skipped', true, 'reason', 'zero_wpm');
  end if;

  -- Letters correct at the end. Older clients don't send it: estimate from correct_chars
  -- (letters + spaces of error-free words) so their tests still earn something.
  v_claimed := greatest(0, coalesce(
    v_session.final_correct_letters,
    round(coalesce(v_session.correct_chars, 0) * 5.0 / 6)::integer
  ));
  -- Same plausibility caps as coins: no faster than ~500 WPM, and for passed tests
  -- no more than the characters typed (failed tests are saved with total_chars = 0).
  v_letters := least(v_claimed, ceil(greatest(0, coalesce(v_session.duration_seconds, 0)) * 42.0)::integer);
  if not v_session.failed then
    v_letters := least(v_letters, greatest(0, coalesce(v_session.total_chars, 0)));
  end if;

  if v_letters <= 0 then
    return jsonb_build_object('skipped', true, 'reason', 'no_letters');
  end if;

  v_play_date := (timezone('utc', coalesce(v_session.created_at, now())))::date;
  v_prog := public.ensure_user_progression(v_session.user_id);
  v_level_before := v_prog.level;
  v_total_before := v_prog.total_xp;

  if v_session.failed then
    -- Failed: letters only, no multiplier; the streak is left as it was.
    v_new_streak := v_prog.current_streak;
    v_last_play := v_prog.last_play_date;
  else
    if v_prog.last_play_date is null then
      v_new_streak := 1;
    elsif v_prog.last_play_date = v_play_date then
      v_new_streak := greatest(v_prog.current_streak, 1);
    elsif v_prog.last_play_date = v_play_date - 1 then
      v_new_streak := v_prog.current_streak + 1;
    else
      v_new_streak := 1;
    end if;
    v_last_play := v_play_date;

    -- PB: strict beat only (set_typing_session_is_pb also flags ties).
    v_is_pb := coalesce(v_session.is_pb, false) and not exists (
      select 1 from public.typing_sessions ts
      where ts.user_id = v_session.user_id
        and ts.id <> v_session.id
        and ts.mode = v_session.mode
        and ts.amount = v_session.amount
        and ts.failed = false
        and coalesce(ts.adapt_refine, false) = false
        and ts.wpm >= v_session.wpm
    );
    if v_is_pb then v_b_pb := 1.0; end if;

    if coalesce(v_session.accuracy, 0) >= 100 then
      v_b_acc := 0.5;
    elsif coalesce(v_session.accuracy, 0) >= 98 then
      v_b_acc := 0.2;
    end if;

    select coalesce(avg(ts.wpm), 0), count(*)::integer
      into v_avg_wpm, v_sample_count
    from public.typing_sessions ts
    where ts.user_id = v_session.user_id
      and ts.failed = false
      and ts.wpm > 0
      and ts.id <> v_session.id
      and (
        ts.created_at < v_session.created_at
        or (ts.created_at = v_session.created_at and ts.id::text < v_session.id::text)
      );
    if v_sample_count >= 5 and v_avg_wpm > 0 then
      if v_session.wpm >= v_avg_wpm * 1.10 then
        v_b_avg := 0.5;
      elsif v_session.wpm > v_avg_wpm then
        v_b_avg := 0.25;
      end if;
    end if;

    if v_new_streak >= 14 then
      v_b_streak := 0.5;
    elsif v_new_streak >= 7 then
      v_b_streak := 0.25;
    elsif v_new_streak >= 3 then
      v_b_streak := 0.1;
    end if;

    if v_session.punctuation or v_session.numbers then
      v_b_mod := 0.15;
    end if;

    v_mult := least(3.0, 1 + v_b_pb + v_b_acc + v_b_avg + v_b_streak + v_b_mod);
  end if;

  v_raw := greatest(1, floor(v_letters * v_mult)::integer);

  if v_prog.daily_xp_date is distinct from v_play_date then
    v_daily_xp := 0;
  else
    v_daily_xp := v_prog.daily_xp;
  end if;

  v_awarded := public.apply_daily_xp_soft_cap(v_daily_xp, v_raw);
  v_total_after := v_total_before + v_awarded;

  -- Level 1 ends on the 5th passed test; from level 2 on, levels come from XP earned since then.
  v_tests := coalesce(v_prog.qualifying_tests, 0) + case when v_session.failed then 0 else 1 end;
  v_base := v_prog.level2_xp_base;
  if v_base is null and v_tests >= 5 then
    v_base := v_total_after;
  end if;
  select * into v_level_info from public.compute_progress_level(v_total_after, v_tests, v_base);
  v_level_after := v_level_info.level;
  v_xp_into := v_level_info.xp_into_level;
  v_xp_to_next := v_level_info.xp_to_next;
  v_leveled_up := v_level_after > v_level_before;

  if v_leveled_up then
    begin
      v_reward_coins := public.grant_level_rewards(v_session.user_id, v_level_before, v_level_after, p_session_id);
    exception when others then
      v_reward_coins := 0;
    end;
  end if;

  v_reason := jsonb_build_object(
    'version', 2,
    'letters', v_letters,
    'claimedLetters', v_claimed,
    'failed', v_session.failed,
    'multiplier', v_mult,
    'bonuses', jsonb_build_object(
      'pb', v_b_pb,
      'accuracy', v_b_acc,
      'aboveAverage', v_b_avg,
      'streak', v_b_streak,
      'modifiers', v_b_mod
    ),
    'rawBeforeCap', v_raw,
    'softCapped', v_awarded < v_raw,
    'mode', v_session.mode,
    'amount', v_session.amount,
    'isPb', v_is_pb,
    'levelRewardCoins', v_reward_coins
  );

  update public.user_progression
  set
    total_xp = v_total_after,
    level = v_level_after,
    xp_into_level = v_xp_into,
    qualifying_tests = v_tests,
    level2_xp_base = v_base,
    current_streak = v_new_streak,
    longest_streak = greatest(longest_streak, v_new_streak),
    last_play_date = v_last_play,
    daily_xp = v_daily_xp + v_awarded,
    daily_xp_date = v_play_date,
    updated_at = now()
  where user_id = v_session.user_id;

  insert into public.xp_events (
    user_id, session_id, xp_awarded, leveled_up,
    level_before, level_after, streak_after, reason
  ) values (
    v_session.user_id, p_session_id, v_awarded, v_leveled_up,
    v_level_before, v_level_after, v_new_streak, v_reason
  );

  return jsonb_build_object(
    'skipped', false,
    'duplicate', false,
    'xpGained', v_awarded,
    'leveledUp', v_leveled_up,
    'levelBefore', v_level_before,
    'newLevel', v_level_after,
    'totalXp', v_total_after,
    'xpIntoLevel', v_xp_into,
    'xpToNext', v_xp_to_next,
    'streak', v_new_streak,
    'longestStreak', greatest(v_prog.longest_streak, v_new_streak),
    'title', public.level_title(v_level_after),
    'percentToNext', case
      when v_xp_to_next > 0 then round((v_xp_into::numeric / v_xp_to_next) * 1000) / 10
      else 0
    end,
    'levelRewardCoins', v_reward_coins,
    'reason', v_reason
  );
end;
$$;

-- Existing players: count passed tests, start level 2 at base 0, recompute levels.
update public.user_progression up
set qualifying_tests = coalesce((
      select count(*)::integer from public.typing_sessions ts
      where ts.user_id = up.user_id and ts.failed = false
    ), 0),
    updated_at = now();

update public.user_progression
set level2_xp_base = case when qualifying_tests >= 5 then 0 else null end;

update public.user_progression up
set level = li.level,
    xp_into_level = li.xp_into_level
from public.user_progression src
cross join lateral public.compute_progress_level(src.total_xp, src.qualifying_tests, src.level2_xp_base) li
where src.user_id = up.user_id;

-- Players already on level 2+ get their level rewards (no level-up screen for these).
select public.grant_level_rewards(up.user_id, 1, up.level, null)
from public.user_progression up
where up.level >= 2;

revoke all on table public.level_rewards from anon, authenticated;
revoke all on function public.award_session_xp(uuid) from public, anon, authenticated;
revoke all on function public.grant_level_rewards(text, integer, integer, uuid) from public, anon, authenticated;
revoke all on function public.compute_progress_level(integer, integer, integer) from public;
grant execute on function public.award_session_xp(uuid) to service_role;
grant execute on function public.grant_level_rewards(text, integer, integer, uuid) to service_role;
grant execute on function public.compute_progress_level(integer, integer, integer) to anon, authenticated;
grant execute on function public.xp_needed_for_level(integer) to anon, authenticated;
