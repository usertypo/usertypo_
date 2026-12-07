-- Full account reset: back to how a brand-new account starts.
--   Clears tests, diagnostics, XP/levels, friends, friend requests, blocks (as before)
--   plus coins (wallet + ledger, then the fresh 500-coin starter wallet),
--   synced Look & Feel settings, and privacy/social preferences (back to defaults).
--   Kept: identity (username, display name, avatar, public id, country), badges, ban state.

create or replace function public.reset_my_account_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.jwt() ->> 'sub';
  v_sessions integer := 0;
begin
  if v_me is null or trim(v_me) = '' then
    raise exception 'not_authenticated';
  end if;

  if not exists (select 1 from public.profiles p where p.user_id = v_me) then
    raise exception 'user_not_found';
  end if;

  delete from public.typing_session_diagnostics d where d.user_id = v_me;
  delete from public.xp_events x where x.user_id = v_me;
  delete from public.coin_transactions ct where ct.user_id = v_me;
  delete from public.typing_sessions ts where ts.user_id = v_me;
  get diagnostics v_sessions = row_count;

  delete from public.friend_requests fr
  where fr.from_user_id = v_me or fr.to_user_id = v_me;

  delete from public.friendships f
  where f.user_id = v_me or f.friend_id = v_me;

  delete from public.user_blocks ub
  where ub.blocker_id = v_me or ub.blocked_id = v_me;

  delete from public.user_progression up where up.user_id = v_me;
  insert into public.user_progression (user_id) values (v_me);

  -- Fresh wallet: same as a new sign-up (500 starter coins + its ledger row).
  delete from public.user_wallets w where w.user_id = v_me;
  perform public.ensure_user_wallet(v_me);

  update public.profiles
  set look_feel = '{}'::jsonb,
      show_on_leaderboard = true,
      allow_friend_requests = true,
      profile_visibility = 'public',
      updated_at = now()
  where user_id = v_me;

  return jsonb_build_object('ok', true, 'sessions_deleted', v_sessions);
end;
$$;

revoke all on function public.reset_my_account_data() from public, anon;
grant execute on function public.reset_my_account_data() to authenticated;
