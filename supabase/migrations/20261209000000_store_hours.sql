-- Opening hours and the open/close switch for online ordering.
--
-- Each brand has its usual weekly hours, in South African time. The website takes orders for a brand only while it's
-- within those hours and its switch is on. The same hours go to the brand's Uber Eats stores (linked to the kitchen
-- screen), which Uber then keeps to by itself.
--
-- Switching a brand off closes it until a set time, the next opening, so a forgotten switch can't lose days of orders.
-- Every change goes through the kitchen function; anyone can read the hours and whether a brand is open.

create table public.store_ordering (
  brand text primary key references public.brands (key) on update cascade on delete cascade,
  -- {"monday": ["11:00", "21:00"], ...}: one opening and closing time a day. A day that isn't there is closed.
  -- Null until they're set: until then the website takes orders at any time while it's switched on.
  hours jsonb check (hours is null or jsonb_typeof(hours) = 'object'),
  -- Switched off: ordering on the website comes back by itself at this time. 'infinity' when there's no opening to wait
  -- for (no hours set), so it stays off until it's switched on.
  website_off_until timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

insert into public.store_ordering (brand) select key from public.brands on conflict do nothing;

alter table public.store_ordering enable row level security;
revoke all on public.store_ordering from anon, authenticated;
grant select on public.store_ordering to anon, authenticated;
grant all on public.store_ordering to service_role;
create policy "anyone reads opening hours" on public.store_ordering for select to anon, authenticated using (true);

-- Whether each brand takes orders on the website at p_at, and when that changes.
--   open          within its hours (or none set) and switched on
--   switched_off  switched off by hand, until off_until
--   opens_at      when it's closed: when it next opens. Null when nothing will open it (switched off with no hours)
--   closes_at     when it's open: the end of today's hours. Null with no hours set
--   close_until   when switching it off now would end: the next opening, or the one after if it's closed by its hours
--                 already (switching off then means "don't open next time"). Null with no hours set
create or replace function public.ordering_status(p_at timestamptz default now())
returns table (
  brand text, open boolean, switched_off boolean, off_until timestamptz, hours jsonb,
  opens_at timestamptz, closes_at timestamptz, close_until timestamptz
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
      offset case when w.slot_ends is null then 1 else 0 end limit 1) as close_until
  from w;
$$;

revoke execute on function public.ordering_status(timestamptz) from public;
grant execute on function public.ordering_status(timestamptz) to anon, authenticated, service_role;
