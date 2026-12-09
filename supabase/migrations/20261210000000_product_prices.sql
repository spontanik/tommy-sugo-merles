-- The product list sets the prices. Until now the website's prices came from Yoco; now they come from the product
-- list in /admin (Products), matched on the SKU, and the till's prices are sent to Yoco from there ("Send to Yoco").
--
--   price       what the website charges (and the till, unless it has its own)
--   till_price  what the Yoco till charges, when it's different. Blank: the same as price
--
-- A website item linked to a Yoco variant shows its product's price when there is one: an active product with a
-- price, and the SKU on only that one variant (two sizes sharing a SKU would otherwise get the same price). Anything
-- else still shows Yoco's price, as before. Switched off or deleted in Yoco still means not on sale.
-- Extras' prices (modifiers) still come from Yoco.

alter table public.products
  add column till_price numeric(10, 2) check (till_price >= 0);

-- The website price for a SKU from the product list, or null when the list doesn't decide it.
create or replace function private.product_price(p_sku text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select p.price from public.products p
  where p.sku = p_sku and p.is_active and p.price is not null
    and (select count(distinct c.yoco_id) from public.yoco_catalogue c
         where c.sku = p_sku and c.kind = 'variant' and not c.is_deleted) = 1;
$$;

create or replace function private.yoco_live_price(p_brand text, p_yoco_id text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case when c.is_deleted or not c.is_available then null else coalesce(private.product_price(c.sku), c.price) end
  from public.yoco_catalogue c
  where c.brand = p_brand and c.yoco_id = p_yoco_id;
$$;

create or replace function private.yoco_item_choices(p_brand text, p_yoco_id text, p_choices jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_agg(
           jsonb_build_object('id', c.yoco_id, 'label', c.option_label, 'price', coalesce(private.product_price(c.sku), c.price),
             'groups', private.yoco_groups_on(c.modifier_groups, p_choices))
           order by c.option_label)
  from public.yoco_catalogue linked
  join public.yoco_catalogue c on c.brand = linked.brand and c.item_id = linked.item_id
  where linked.brand = p_brand and linked.yoco_id = p_yoco_id
    and c.kind = 'variant' and not c.is_deleted and c.is_available and c.price is not null
    and (c.yoco_id = p_yoco_id or coalesce((p_choices->>c.yoco_id)::boolean, not c.off_by_default));
$$;

create or replace function private.yoco_catalogue_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  live numeric := case when new.is_deleted or not new.is_available then null
    else coalesce(private.product_price(new.sku), new.price) end;
begin
  update public.menu_items set price = live
    where brand = new.brand and yoco_id = new.yoco_id and price is distinct from live;
  update public.shop_items set price = live
    where brand = new.brand and yoco_id = new.yoco_id and price is distinct from live;
  update public.menu_items set yoco_listed = not new.is_deleted
    where brand = new.brand and yoco_id = new.yoco_id and yoco_listed is distinct from (not new.is_deleted);
  -- A change to one variant changes the choices of every menu item linked to that Yoco item.
  if new.item_id is not null then
    update public.menu_items m set yoco_options = private.yoco_item_choices(m.brand, m.yoco_id, m.yoco_choices)
      from public.yoco_catalogue c
      where c.brand = new.brand and c.item_id = new.item_id
        and m.brand = c.brand and m.yoco_id = c.yoco_id
        and m.yoco_options is distinct from private.yoco_item_choices(m.brand, m.yoco_id, m.yoco_choices);
  end if;
  return null;
end;
$$;

-- A product's price, SKU or In use changing moves the website straight away: the items linked to its Yoco variant,
-- and the size choices of every item sharing that Yoco item.
create or replace function private.products_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  skus text[] := array_remove(array[
    case when tg_op <> 'INSERT' then old.sku end,
    case when tg_op <> 'DELETE' then new.sku end], null);
begin
  update public.menu_items m set price = private.yoco_live_price(m.brand, m.yoco_id)
    from public.yoco_catalogue c
    where c.sku = any(skus) and c.kind = 'variant' and m.brand = c.brand and m.yoco_id = c.yoco_id
      and m.price is distinct from private.yoco_live_price(m.brand, m.yoco_id);
  update public.shop_items s set price = private.yoco_live_price(s.brand, s.yoco_id)
    from public.yoco_catalogue c
    where c.sku = any(skus) and c.kind = 'variant' and s.brand = c.brand and s.yoco_id = c.yoco_id
      and s.price is distinct from private.yoco_live_price(s.brand, s.yoco_id);
  update public.menu_items m set yoco_options = private.yoco_item_choices(m.brand, m.yoco_id, m.yoco_choices)
    from public.yoco_catalogue c
    join public.yoco_catalogue linked on linked.brand = c.brand and linked.item_id = c.item_id
    where c.sku = any(skus) and c.kind = 'variant' and m.brand = linked.brand and m.yoco_id = linked.yoco_id
      and m.yoco_options is distinct from private.yoco_item_choices(m.brand, m.yoco_id, m.yoco_choices);
  return null;
end;
$$;

create trigger products_prices after insert or delete or update of sku, price, is_active on public.products
  for each row execute function private.products_changed();
