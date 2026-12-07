-- Each brand has its own Uber Eats account, so each gets its own connection: its own app, sign-in, stores and messages.
--
--   uber_connection   one row per brand (it was one row for both). The secrets in Vault were already kept by brand.
--   uber_stores       every store belongs to one brand's connection: none sells both any more
--   uber_events, uber_api_log   which brand's connection it was

alter table public.uber_connection add column brand text references public.brands (key);
update public.uber_connection set brand = 'tommy';
alter table public.uber_connection drop column id; -- takes the old primary key with it
alter table public.uber_connection add primary key (brand);

-- Merle's starts with the app saved so far, because that app already lists Merle's stores. Saving another one in Merle's
-- Settings replaces it there only.
insert into public.uber_connection (brand, environment, client_id)
  select 'merles', environment, client_id from public.uber_connection where brand = 'tommy';
select public.yoco_secret_set('merles', 'uber_client_secret', public.yoco_secret_get('tommy', 'uber_client_secret'));

update public.uber_stores set brand = case when name ilike '%merle%' then 'merles' else 'tommy' end where brand is null;
alter table public.uber_stores alter column brand set not null;

alter table public.uber_events add column brand text references public.brands (key);
alter table public.uber_api_log add column brand text references public.brands (key);
