-- An item's own price on Uber Eats. Blank: the listed price plus the store's markup. Filled in: exactly this, with no markup.
-- It's the item's price only. Its choices (extras, sauces) still follow the markup.
alter table public.menu_items add column uber_price numeric(10, 2) check (uber_price > 0);
