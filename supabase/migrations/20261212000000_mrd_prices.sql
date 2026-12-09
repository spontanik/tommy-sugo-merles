-- Mr D prices from the product list. Mr D has no API, so its prices are changed by hand from a checklist in /admin.
--   products.mrd_price           a product's own Mr D price. Blank: the price plus the brand's Mr D markup
--   store_ordering.mrd_markup    the brand's Mr D markup %, rounded to a whole rand like Uber Eats'. 0: the same price
alter table public.products
  add column mrd_price numeric(10, 2) check (mrd_price > 0);

alter table public.store_ordering
  add column mrd_markup numeric(5, 2) not null default 0 check (mrd_markup between 0 and 100);
