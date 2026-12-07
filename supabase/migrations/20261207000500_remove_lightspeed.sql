-- Lightspeed isn't used any more. Run this after the functions and the admin pages that read these columns are replaced.
-- lightspeed_api_log stays, with its daily clean-up: TabletPOS's API authorisation (clause 6.3) asks for 12 months of it.
drop table public.lightspeed_skus;
drop table public.lightspeed_test_orders;
drop table public.lightspeed_items;

alter table public.products drop column lightspeed_id;

alter table public.orders
  drop column lightspeed_reference,
  drop column lightspeed_status,
  drop column lightspeed_error,
  drop column lightspeed_sent_at;

alter table public.yoco_connections
  drop constraint yoco_connections_lightspeed_complete,
  drop column lightspeed_location_id,
  drop column lightspeed_location_name,
  drop column lightspeed_payment_method,
  drop column lightspeed_order_profile,
  drop column lightspeed_mode,
  drop column lightspeed_token_hint,
  drop column lightspeed_webhook_at;

create or replace function public.yoco_secret_set(p_brand text, p_kind text, p_value text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  secret_name text := 'yoco_' || p_kind || '_' || p_brand;
  secret_id uuid;
begin
  if p_brand not in ('tommy', 'merles')
    or p_kind not in ('api_key', 'webhook_secret', 'checkout_key', 'checkout_webhook_secret', 'email_key',
                      'payfast_passphrase',
                      'xero_client_secret', 'xero_refresh_token',
                      'uber_client_secret', 'uber_access_token', 'uber_merchant_token') then
    raise exception 'Unknown Yoco secret';
  end if;
  select s.id into secret_id from vault.secrets s where s.name = secret_name;
  if p_value is null then
    delete from vault.secrets s where s.id = secret_id;
  elsif secret_id is null then
    perform vault.create_secret(p_value, secret_name);
  else
    perform vault.update_secret(secret_id, p_value);
  end if;
end;
$$;
