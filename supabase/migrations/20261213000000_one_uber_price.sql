-- One Uber Eats price, shown in two places. The Menu tab's Uber Eats price (menu_items.uber_price) and the Products
-- tab's (products.uber_price) used to be saved apart, and the product's won when the menu was published, so a price
-- typed on the Menu tab could sit there and never reach Uber. Now a change in either place changes the other:
--
--   Menu tab      the price goes to every product the item is linked to (each size's SKU, through its Yoco variant)
--   Products tab  the price shows on every menu item linked to that SKU. An item whose sizes have different prices
--                 shows blank on the Menu tab, and each size keeps its own
--
-- Blank in both still means the listed price plus the store's markup. An item with no product in the list keeps its
-- Menu tab price, as before. A shared product (the drinks) is one price for both brands.

-- The SKUs in the product list that a menu item's Yoco variants carry.
create or replace function private.menu_item_skus(p_brand text, p_options jsonb)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select distinct c.sku
  from jsonb_array_elements(case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end) o
  join public.yoco_catalogue c on c.brand = p_brand and c.yoco_id = o->>'id' and c.kind = 'variant'
  join public.products p on p.sku = c.sku;
$$;

-- Sets the Menu tab price of every item linked to a SKU (or of every item, when p_sku is null) from its products:
-- the one price they share, or blank when they differ or one has none.
create or replace function private.uber_price_to_menu(p_sku text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.menu_items m set uber_price = s.price
  from (
    select i.id, case when count(*) filter (where p.uber_price is null) = 0 and count(distinct p.uber_price) = 1 then min(p.uber_price) end as price
    from public.menu_items i
    cross join lateral private.menu_item_skus(i.brand, i.yoco_options) k(sku)
    join public.products p on p.sku = k.sku
    where p_sku is null or exists (select 1 from private.menu_item_skus(i.brand, i.yoco_options) mine(sku) where mine.sku = p_sku)
    group by i.id
  ) s
  where m.id = s.id and m.uber_price is distinct from s.price;
$$;

create or replace function private.menu_item_uber_price_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from private.menu_item_skus(new.brand, new.yoco_options)) then return null; end if;
  if tg_op = 'UPDATE' and new.uber_price is distinct from old.uber_price then
    -- Typed on the Menu tab. A change that came from a product (a trigger further in) isn't sent back.
    if pg_trigger_depth() = 1 then
      update public.products set uber_price = new.uber_price
        where sku in (select private.menu_item_skus(new.brand, new.yoco_options)) and uber_price is distinct from new.uber_price;
    end if;
  elsif tg_op = 'INSERT' or new.yoco_options is distinct from old.yoco_options or new.brand is distinct from old.brand then
    -- Newly linked: the products' price if they have one, otherwise the item's goes to them.
    if exists (select 1 from public.products where sku in (select private.menu_item_skus(new.brand, new.yoco_options)) and uber_price is not null) then
      perform private.uber_price_to_menu(k.sku) from private.menu_item_skus(new.brand, new.yoco_options) k(sku);
    elsif new.uber_price is not null then
      update public.products set uber_price = new.uber_price where sku in (select private.menu_item_skus(new.brand, new.yoco_options));
    end if;
  end if;
  return null;
end;
$$;

create trigger menu_items_uber_price after insert or update of uber_price, yoco_options, brand on public.menu_items
  for each row execute function private.menu_item_uber_price_changed();

create or replace function private.product_uber_price_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  listed numeric;
begin
  if tg_op = 'INSERT' and new.uber_price is null then
    -- A new product takes the price its menu item already has.
    select m.uber_price into listed from public.menu_items m
      where m.uber_price is not null and exists (select 1 from private.menu_item_skus(m.brand, m.yoco_options) k(sku) where k.sku = new.sku)
      limit 1;
    if listed is not null then
      update public.products set uber_price = listed where sku = new.sku;
      return null;
    end if;
  end if;
  perform private.uber_price_to_menu(new.sku);
  return null;
end;
$$;

create trigger products_uber_price after insert or update of uber_price, sku on public.products
  for each row execute function private.product_uber_price_changed();

-- Bring what's there into line. A product with no price takes its menu item's (the drinks had theirs on the Menu tab
-- only); then every linked menu item shows its products' price, which is the one Uber Eats was already getting.
update public.products p set uber_price = s.price
from (
  select k.sku, min(m.uber_price) as price
  from public.menu_items m cross join lateral private.menu_item_skus(m.brand, m.yoco_options) k(sku)
  where m.uber_price is not null
  group by k.sku
) s
where p.sku = s.sku and p.uber_price is null;

select private.uber_price_to_menu(null);
