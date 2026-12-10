-- The Shop's own switch, apart from the menus.
--
-- A brand's menu takes orders within its hours while its website switch is on (store_ordering). The Shop (frozen pizza,
-- frozen schnitz and the sauces, from both kitchens) is one thing with one switch: on, it takes orders at any hour; off,
-- the pages show "opening soon" in its place and the checkout refuses anything from it. It stays as it's set until it's
-- switched again, and starts off.
-- Changed through the kitchen function; anyone can read whether it's open.

create table public.shop_ordering (
  -- One row only.
  id boolean primary key default true check (id),
  open boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

insert into public.shop_ordering (id) values (true) on conflict do nothing;

alter table public.shop_ordering enable row level security;
revoke all on public.shop_ordering from anon, authenticated;
grant select on public.shop_ordering to anon, authenticated;
grant all on public.shop_ordering to service_role;
create policy "anyone reads whether the shop is open" on public.shop_ordering for select to anon, authenticated using (true);

-- ordering_status, as before, with shop_open on every row: whether the Shop is taking orders (the same for each brand,
-- so a page gets it in the one call). The columns it returns change, so it's dropped and made again.
drop function public.ordering_status(timestamptz);

create function public.ordering_status(p_at timestamptz default now())
returns table (
  brand text, open boolean, switched_off boolean, off_until timestamptz, hours jsonb,
  opens_at timestamptz, closes_at timestamptz, close_until timestamptz, shop_open boolean
)
language sql
stable
set search_path = ''
as $$
  with o as (
    select b.key as brand, s.hours, case when s.website_off_until > p_at then s.website_off_until end as off_until
    from public.brands b left join public.store_ordering s on s.brand = b.key
  ),
  -- Each brand's opening times from yesterday to a week on, as moments in time.
  slots as (
    select o.brand,
      (d.day + (o.hours -> d.name ->> 0)::time) at time zone 'Africa/Johannesburg' as starts,
      (d.day + (o.hours -> d.name ->> 1)::time) at time zone 'Africa/Johannesburg' as ends
    from o
    cross join lateral (
      select g::date as day,
        (array['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])[extract(isodow from g)::int] as name
      from generate_series(((p_at at time zone 'Africa/Johannesburg')::date - 1)::timestamp,
        ((p_at at time zone 'Africa/Johannesburg')::date + 8)::timestamp, interval '1 day') g
    ) d
    where jsonb_typeof(o.hours -> d.name) = 'array'
  ),
  w as (
    select o.*,
      (select min(s.ends) from slots s where s.brand = o.brand and s.starts <= p_at and p_at < s.ends) as slot_ends,
      greatest(p_at, coalesce(o.off_until, p_at)) as t0
    from o
  )
  select w.brand,
    w.off_until is null and (w.hours is null or w.slot_ends is not null) as open,
    w.off_until is not null as switched_off,
    w.off_until,
    w.hours,
    case
      when w.off_until is null and (w.hours is null or w.slot_ends is not null) then null
      when w.hours is null then nullif(w.off_until, 'infinity')
      else (select min(greatest(s.starts, w.t0)) from slots s where s.brand = w.brand and s.ends > w.t0)
    end as opens_at,
    case when w.off_until is null then w.slot_ends end as closes_at,
    (select s.starts from slots s where s.brand = w.brand and s.starts > p_at order by s.starts
      offset case when w.slot_ends is null then 1 else 0 end limit 1) as close_until,
    coalesce((select sh.open from public.shop_ordering sh), false) as shop_open
  from w;
$$;

revoke execute on function public.ordering_status(timestamptz) from public;
grant execute on function public.ordering_status(timestamptz) to anon, authenticated, service_role;
