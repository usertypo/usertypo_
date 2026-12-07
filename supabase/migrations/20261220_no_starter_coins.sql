-- New accounts start with 0 coins (no more 500-coin starter bonus).
-- The wallet is still created the first time it is needed (first wallet read or coin
-- award), just empty and without a 'starter_bonus' ledger row. reset_my_account_data()
-- uses this too, so a reset also lands on 0 coins.
-- Existing wallets and their past starter_bonus rows are left as they are.

create or replace function public.ensure_user_wallet(p_user_id text)
returns public.user_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets%rowtype;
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
  values (p_user_id, 0, 0, now())
  on conflict (user_id) do nothing
  returning * into v_wallet;

  if v_wallet.user_id is null then
    select * into v_wallet from public.user_wallets where user_id = p_user_id;
  end if;

  return v_wallet;
end;
$$;

revoke all on function public.ensure_user_wallet(text) from public, anon, authenticated;
grant execute on function public.ensure_user_wallet(text) to service_role;
