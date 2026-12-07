-- Publishing our menu to Uber Eats. An upload replaces the store's whole menu, so an admin sees the changes first, and
-- the menu that was there is kept.
--
--   uber_stores.menu_*   the store's markup, and what was last published to it
--   uber_menu_uploads    every upload: what was on Uber before it, and what was sent

alter table public.uber_stores
  -- A percentage on top of our own prices, rounded to a whole rand. 0: the same prices.
  add column menu_markup numeric(5, 2) not null default 0 check (menu_markup between 0 and 100),
  add column menu_published_at timestamptz,
  -- A fingerprint of our menu as it was published, to tell when it has changed since.
  add column menu_key text;

create table public.uber_menu_uploads (
  id bigint generated always as identity primary key,
  store_id text not null,
  started_at timestamptz not null default now(),
  started_by uuid,
  items int not null,
  -- The menu on Uber before this one. Null when there wasn't one.
  previous jsonb,
  sent jsonb not null,
  -- When Uber took it. Null with an error when it didn't, or when Uber never answered.
  done_at timestamptz,
  error text
);
create index uber_menu_uploads_store_idx on public.uber_menu_uploads (store_id, started_at);

-- Only the backend reads and writes it: /admin asks uber-admin.
alter table public.uber_menu_uploads enable row level security;
revoke all on public.uber_menu_uploads from anon, authenticated;
grant all on public.uber_menu_uploads to service_role;

select cron.schedule('uber-menu-cleanup', '37 3 * * *',
  $$delete from public.uber_menu_uploads where started_at < now() - interval '13 months'$$);
