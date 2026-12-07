-- What's on the Uber Eats and Mr D menus, for the Products tab to compare with the product list.
--   Uber Eats  a copy of each store's menu, read by the menu-check function
--   Mr D       typed in by an admin, because Mr D has no way to read it
-- Read and written only by the menu-check function.
create table public.channel_items (
  id bigint generated always as identity primary key,
  channel text not null check (channel in ('uber_eats', 'mr_d')),
  brand text not null references public.brands (key),
  -- The Uber Eats store. Mr D has one menu per brand, so there it's the brand.
  store_id text not null,
  -- Uber's own id for the item. On Mr D, its name in lower case, so a link survives a change of price.
  item_id text not null,
  -- The code the item carries on Uber Eats. One that's in the product list needs no link.
  code text,
  name text not null,
  price numeric(10, 2),
  -- The product an admin linked it to.
  sku text references public.products (sku) on update cascade on delete set null,
  synced_at timestamptz not null default now(),
  unique (channel, store_id, item_id)
);
create index channel_items_sku_idx on public.channel_items (sku) where sku is not null;
alter table public.channel_items enable row level security;
revoke all on public.channel_items from anon, authenticated;
grant all on public.channel_items to service_role;
