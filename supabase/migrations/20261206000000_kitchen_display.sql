-- The kitchen display (admin.spontanik.co.za/kitchen): one screen for orders from the website, Mr D and Uber Eats.
--
-- Website orders arrive by themselves when they're paid. Mr D and Uber Eats orders are added on the screen by hand
-- (quick-add) until those platforms can send them to us: the staff type the platform's order number and tap the
-- items from the Yoco catalogue. They're already paid on the platform, so they go straight to "received".
--
-- Kitchen logins can use the kitchen screen and nothing else. Admins can use it too.

-- ---------- Orders: where each one came from ----------
alter table public.orders
  add column channel text not null default 'website' check (channel in ('website', 'mr_d', 'uber_eats')),
  -- The platform's own order number, which the driver quotes at pick-up.
  add column platform_ref text check (platform_ref is null or platform_ref ~ '^[A-Za-z0-9][A-Za-z0-9 #-]{0,39}$'),
  add column kitchen_note text check (kitchen_note is null or length(kitchen_note) between 1 and 300),
  add column added_by uuid references auth.users (id) on delete set null;

-- Platform orders don't come with the customer's email. Website orders still need one, for the order email.
alter table public.orders alter column customer_email drop not null;
alter table public.orders
  add constraint orders_website_email check (channel <> 'website' or customer_email is not null),
  add constraint orders_platform_ref check ((channel = 'website') = (platform_ref is null));

-- The same platform order can't be added twice, unless the first one was cancelled (a mistake, typed again).
create unique index orders_platform_ref_idx on public.orders (channel, upper(platform_ref))
  where platform_ref is not null and status <> 'cancelled';

-- What the kitchen screen asks for: the orders still in the kitchen.
create index orders_kitchen_idx on public.orders (status, paid_at) where status in ('received', 'preparing', 'ready');

-- ---------- Order lines: items taken straight from the Yoco catalogue ----------
-- Website lines point at a website menu or shop item. Quick-add lines point at a Yoco variant instead (variant_id),
-- and carry its SKU, which is the Xero item code.
alter table public.order_lines drop constraint order_lines_kind_check;
alter table public.order_lines alter column item_id drop not null;
alter table public.order_lines
  add column sku text,
  add constraint order_lines_kind_check check (kind in ('menu', 'shop', 'catalogue')),
  add constraint order_lines_item_check check (case when kind = 'catalogue' then variant_id is not null else item_id is not null end);

-- ---------- Kitchen logins ----------
create table public.kitchen_staff (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now()
);

alter table public.kitchen_staff enable row level security;
revoke all on public.kitchen_staff from anon, authenticated;
grant select on public.kitchen_staff to authenticated;
grant all on public.kitchen_staff to service_role;

create or replace function private.can_use_kitchen()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()))
      or exists (select 1 from public.kitchen_staff where user_id = (select auth.uid()));
$$;

revoke execute on function private.can_use_kitchen() from public, anon;
grant execute on function private.can_use_kitchen() to authenticated;

create policy "admins read kitchen staff, staff read themselves" on public.kitchen_staff
  for select to authenticated using ((select private.is_admin()) or user_id = (select auth.uid()));

-- The kitchen reads orders, their lines and the Yoco catalogue (for quick-add). Every change goes through the
-- kitchen function. The column grants on orders still keep out the collection code and the customer's link.
create policy "kitchen reads orders" on public.orders
  for select to authenticated using ((select private.can_use_kitchen()));
create policy "kitchen reads order lines" on public.order_lines
  for select to authenticated using ((select private.can_use_kitchen()));
create policy "kitchen reads yoco catalogue" on public.yoco_catalogue
  for select to authenticated using ((select private.can_use_kitchen()));

grant select (channel, platform_ref, kitchen_note) on public.orders to authenticated;

-- An invite for someone who already has a login (a customer account, say) adds that login rather than a new one.
-- The function can't read auth.users through the Data API, so it asks here.
create or replace function public.kitchen_user_id(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(trim(p_email)) limit 1;
$$;

revoke execute on function public.kitchen_user_id(text) from public, anon, authenticated;
grant execute on function public.kitchen_user_id(text) to service_role;
