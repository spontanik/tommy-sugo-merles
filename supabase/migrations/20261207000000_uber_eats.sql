-- Uber Eats orders arriving by themselves, through Uber's Eats Marketplace API.
--
-- Uber tells uber-webhook about an order, the backend fetches it, and it lands on the kitchen screen. The kitchen
-- accepts it there (Uber cancels it after 11.5 minutes otherwise), and Ready on the screen tells Uber's courier.
-- Typing an Uber Eats order in by hand still works, for when the connection is down.
--
--   uber_connection   one row: which Uber app the backend uses, test or live (secrets are in Vault)
--   uber_stores       the Uber Eats stores linked to the app, and which brand each one sells
--   uber_events       every notification Uber sent, so one sent twice is only handled once
--   uber_api_log      every call made to Uber

-- ---------- Orders: what Uber knows about them ----------
alter table public.orders
  -- Uber's own id for the order. Only on orders that came through the API, not ones typed in.
  add column platform_order_id text unique,
  -- offered: waiting for the kitchen to accept. accepted: the kitchen took it. ready: Uber knows it's ready.
  add column platform_state text check (platform_state in ('offered', 'accepted', 'ready')),
  add column platform_accept_by timestamptz,
  -- For an order placed for later: when the customer wants it.
  add column due_at timestamptz,
  -- When the customer last changed the order after placing it.
  add column platform_changed_at timestamptz,
  -- Why Uber couldn't be told something (that the order is ready, say).
  add column platform_error text,
  add constraint orders_platform_order check ((platform_order_id is null) = (platform_state is null));

-- Cancelled on the platform, by the customer or by Uber.
alter table public.orders drop constraint orders_cancel_reason_check;
alter table public.orders add constraint orders_cancel_reason_check check (cancel_reason in ('staff', 'unpaid', 'platform'));

-- An allergy or a long request must never be cut short.
alter table public.orders drop constraint orders_kitchen_note_check;
alter table public.orders add constraint orders_kitchen_note_check check (kitchen_note is null or length(kitchen_note) between 1 and 2000);

-- Uber's order numbers are only five characters, so they come round again. A number has to be unique among the orders
-- still in the kitchen, not for ever.
drop index public.orders_platform_ref_idx;
create unique index orders_platform_ref_idx on public.orders (channel, upper(platform_ref))
  where platform_ref is not null and status in ('received', 'preparing', 'ready');

grant select (platform_order_id, platform_state, platform_accept_by, due_at, platform_changed_at, platform_error, cancel_reason, cancelled_at)
  on public.orders to authenticated;

-- ---------- Order lines: items as the platform describes them ----------
-- variant_id is filled in when the item's code matches a Yoco item, and empty when it doesn't: an order is never
-- turned away because of a missing code.
alter table public.order_lines drop constraint order_lines_kind_check;
alter table public.order_lines drop constraint order_lines_item_check;
alter table public.order_lines
  -- What the customer asked for on this item, allergies first.
  add column note text,
  add constraint order_lines_kind_check check (kind in ('menu', 'shop', 'catalogue', 'platform')),
  add constraint order_lines_item_check check (
    case kind when 'platform' then true when 'catalogue' then variant_id is not null else item_id is not null end);

-- ---------- The connection ----------
create table public.uber_connection (
  id boolean primary key default true check (id),
  -- sandbox: Uber's test stores and test orders. production: real ones.
  environment text not null default 'sandbox' check (environment in ('sandbox', 'production')),
  client_id text,
  token_expires_at timestamptz,
  -- The store owner's sign-in in progress: a random value Uber hands back, so only the admin who started it can finish it.
  pending_state text,
  pending_by uuid,
  pending_until timestamptz,
  -- Until when the store owner's sign-in can be used to link stores.
  merchant_until timestamptz,
  last_event_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.uber_connection (id) values (true);
create trigger uber_connection_touch before update on public.uber_connection
  for each row execute function public.touch_updated_at();

create table public.uber_stores (
  store_id text primary key,
  name text not null default '',
  -- Null when the store sells both brands: each item then goes to the brand whose menu it's on.
  brand text references public.brands (key),
  linked_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.uber_events (
  event_id text primary key,
  event_type text not null,
  store_id text,
  order_id text,
  outcome text,
  received_at timestamptz not null default now(),
  handled_at timestamptz
);
create index uber_events_received_idx on public.uber_events (received_at);

-- Method, path, status and time taken, never a token or a body.
create table public.uber_api_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  method text not null,
  path text not null,
  status int,
  ms int,
  error text
);
create index uber_api_log_at_idx on public.uber_api_log (at);

-- Only the backend reads and writes these: /admin asks uber-admin.
alter table public.uber_connection enable row level security;
alter table public.uber_stores enable row level security;
alter table public.uber_events enable row level security;
alter table public.uber_api_log enable row level security;
revoke all on public.uber_connection, public.uber_stores, public.uber_events, public.uber_api_log from anon, authenticated;
grant all on public.uber_connection, public.uber_stores, public.uber_events, public.uber_api_log to service_role;

select cron.schedule('uber-log-cleanup', '31 3 * * *',
  $$delete from public.uber_api_log where at < now() - interval '13 months';
    delete from public.uber_events where received_at < now() - interval '13 months'$$);

-- The Uber app's secret, its access token and the store owner's short-lived sign-in join the other secrets in Vault.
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
                      'payfast_passphrase', 'lightspeed_token', 'lightspeed_webhook_secret',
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
