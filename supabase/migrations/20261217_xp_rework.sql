-- XP rework
--   XP = letters correct at the end of the test (first try or fixed) × multiplier
--   multiplier = 1 + bonuses, capped at ×3:
--     new PB (strict) +1.0 | 100% accuracy +0.5, ≥98% +0.2
--     WPM ≥10% above your average +0.5, above average +0.25 (needs 5 earlier tests)
--     streak ≥14d +0.5, ≥7d +0.25, ≥3d +0.1 | punctuation or numbers +0.15
--   Failed tests: letters only, no multiplier, and they don't advance the streak.
--   Level curve ×5 (500 × L^1.45), daily soft cap 400 → 4000. Existing XP ×5 so levels stay put.

alter table public.typing_sessions
  add column if not exists final_correct_letters integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'typing_sessions_final_correct_letters_check'
  ) then
    alter table public.typing_sessions
      add constraint typing_sessions_final_correct_letters_check
      check (final_correct_letters is null or final_correct_letters >= 0);
  end if;
end $$;

create or replace function public.xp_needed_for_level(p_level integer)
returns integer
language sql
immutable
as $$
  select greatest(1, floor(500 * power(greatest(p_level, 1)::numeric, 1.45))::integer);
$$;

create or replace function public.apply_daily_xp_soft_cap(p_daily_xp integer, p_gain integer)
returns integer
language plpgsql
immutable
as $$
declare
  v_cap constant integer := 4000;
  v_daily integer := greatest(coalesce(p_daily_xp, 0), 0);
  v_gain integer := greatest(coalesce(p_gain, 0), 0);
  v_room integer;
  v_over integer;
begin
  if v_gain <= 0 then
    return 0;
  end if;
  if v_daily >= v_cap then
    return greatest(1, floor(v_gain * 0.25)::integer);
  end if;
  v_room := v_cap - v_daily;
  if v_gain <= v_room then
    return v_gain;
  end if;
  v_over := v_gain - v_room;
  return v_room + greatest(1, floor(v_over * 0.25)::integer);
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

  select * into v_level_info from public.compute_level_from_total_xp(v_total_after);
  v_level_after := v_level_info.level;
  v_xp_into := v_level_info.xp_into_level;
  v_xp_to_next := v_level_info.xp_to_next;
  v_leveled_up := v_level_after > v_level_before;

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
    'isPb', v_is_pb
  );

  update public.user_progression
  set
    total_xp = v_total_after,
    level = v_level_after,
    xp_into_level = v_xp_into,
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
    'reason', v_reason
  );
end;
$$;

-- Existing players keep their level and ring progress under the ×5 curve.
update public.user_progression up
set total_xp = up.total_xp * 5,
    daily_xp = coalesce(up.daily_xp, 0) * 5,
    level = li.level,
    xp_into_level = li.xp_into_level,
    updated_at = now()
from public.user_progression src
cross join lateral public.compute_level_from_total_xp(src.total_xp * 5) li
where src.user_id = up.user_id;

revoke all on function public.award_session_xp(uuid) from public, anon, authenticated;
revoke all on function public.apply_daily_xp_soft_cap(integer, integer) from public, anon, authenticated;
revoke all on function public.xp_needed_for_level(integer) from public;
grant execute on function public.award_session_xp(uuid) to service_role;
grant execute on function public.xp_needed_for_level(integer) to anon, authenticated;
