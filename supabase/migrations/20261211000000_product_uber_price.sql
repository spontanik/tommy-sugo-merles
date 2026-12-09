-- A product's own Uber Eats price. Blank: the website price plus the store's markup, as before. Set: exactly this on
-- Uber Eats, whatever the markup. It's per SKU, so each size can have its own. It wins over a menu item's Uber Eats price
-- (Menu tab), which covers every size of the item at once.
alter table public.products
  add column uber_price numeric(10, 2) check (uber_price > 0);
