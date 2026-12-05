-- Re-sending a friend request (e.g. after unfriending or a decline) reuses the old
-- friend_requests row. It reset status but kept created_at, so the Pending tab showed
-- "Requested 89d ago" for a request sent seconds earlier. Reset created_at too.
-- Same function as before otherwise.

create or replace function public.send_friend_request(p_to_user_id text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_me text := auth.jwt() ->> 'sub';
  v_target text := trim(coalesce(p_to_user_id, ''));
  v_reverse_request_id uuid;
  v_request_id uuid;
  v_allow_requests boolean;
begin
  if v_me is null then raise exception 'not_authenticated'; end if;
  if v_target = '' then raise exception 'invalid_target'; end if;
  if v_target = v_me then raise exception 'cannot_friend_self'; end if;
  if not exists (select 1 from public.profiles p where p.user_id = v_target) then
    raise exception 'user_not_found';
  end if;
  if public._friendship_exists(v_me, v_target) then raise exception 'already_friends'; end if;
  if exists (
    select 1 from public.user_blocks ub
    where ub.blocker_id = v_target and ub.blocked_id = v_me
  ) then raise exception 'blocked_by_user'; end if;
  if exists (
    select 1 from public.user_blocks ub
    where ub.blocker_id = v_me and ub.blocked_id = v_target
  ) then raise exception 'you_blocked_user'; end if;

  select fr.id into v_reverse_request_id
  from public.friend_requests fr
  where fr.from_user_id = v_target
    and fr.to_user_id = v_me
    and fr.status = 'pending'
  limit 1;
  if v_reverse_request_id is not null then
    perform public.accept_friend_request(v_reverse_request_id);
    return v_reverse_request_id;
  end if;

  select coalesce(p.allow_friend_requests, true) into v_allow_requests
  from public.profiles p where p.user_id = v_target;
  if v_allow_requests is not true then raise exception 'friend_requests_disabled'; end if;

  if exists (
    select 1 from public.friend_requests fr
    where fr.from_user_id = v_me
      and fr.to_user_id = v_target
      and fr.status = 'pending'
  ) then raise exception 'request_already_sent'; end if;

  update public.friend_requests fr
  set status = 'pending', created_at = now(), updated_at = now()
  where fr.from_user_id = v_me
    and fr.to_user_id = v_target
    and fr.status <> 'pending'
  returning fr.id into v_request_id;

  if v_request_id is null then
    insert into public.friend_requests (from_user_id, to_user_id, status)
    values (v_me, v_target, 'pending')
    on conflict (from_user_id, to_user_id) do update
      set status = 'pending', created_at = now(), updated_at = now()
    returning id into v_request_id;
  end if;

  return v_request_id;
end;
$function$;
