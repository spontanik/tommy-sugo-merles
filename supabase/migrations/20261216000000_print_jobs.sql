-- Tickets for the kitchen's receipt printer, from a kitchen screen in a browser.
--
-- A web page can't reach a printer, and old Safari won't let it reach a program on the same Mac either. So the kitchen
-- page leaves each ticket here, and the print helper on the kitchen Mac (print-helper/kitchen-printer.rb) collects it
-- every few seconds, prints it and says how it went. The Android kitchen app still prints straight to the printer.
--
-- Kitchen staff may add tickets and read them back (to see whether one printed). The helper has no login: it calls the
-- two functions below with its own secret key, whose SHA-256 sits in print_helper. A ticket that waits more than 15
-- minutes is skipped, so a Mac that was off doesn't print a pile of old orders when it wakes. Rows go after a week.

create table public.print_jobs (
  id bigint generated always as identity primary key,
  order_id uuid references public.orders (id) on delete cascade,
  label text not null check (char_length(label) <= 120),
  ticket jsonb not null check (octet_length(ticket::text) <= 20000),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  printed_at timestamptz,
  error text
);
create index print_jobs_waiting on public.print_jobs (id) where printed_at is null and error is null;
create index print_jobs_created on public.print_jobs (created_at);

alter table public.print_jobs enable row level security;
revoke all on public.print_jobs from anon, authenticated;
grant select on public.print_jobs to authenticated;
grant insert (order_id, label, ticket) on public.print_jobs to authenticated;
grant all on public.print_jobs to service_role;

create policy "kitchen adds print jobs" on public.print_jobs
  for insert to authenticated with check ((select private.can_use_kitchen()));
create policy "kitchen reads print jobs" on public.print_jobs
  for select to authenticated using ((select private.can_use_kitchen()));

-- One row: the helper's key (as a hash) and when it last checked in, which the Printer window shows.
create table public.print_helper (
  id int primary key default 1 check (id = 1),
  token_sha256 text not null,
  seen_at timestamptz
);
alter table public.print_helper enable row level security;
revoke all on public.print_helper from anon, authenticated;
grant select (seen_at) on public.print_helper to authenticated;
grant all on public.print_helper to service_role;
create policy "kitchen reads when the helper checked in" on public.print_helper
  for select to authenticated using ((select private.can_use_kitchen()));

insert into public.print_helper (token_sha256)
values ('f3485a734323319f54b25031dd722c1fea165f388e54ac505fadef7ba75a2b19');

create or replace function private.print_helper_ok(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.print_helper
    where token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  );
$$;
revoke execute on function private.print_helper_ok(text) from public, anon, authenticated;

-- The helper takes the tickets waiting for it. A ticket it took but never answered for is offered again after a minute.
create or replace function public.claim_print_jobs(p_token text)
returns table (id bigint, label text, ticket jsonb)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.print_helper_ok(p_token) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  update public.print_helper set seen_at = now() where print_helper.id = 1;
  return query
    with waiting as (
      select j.id from public.print_jobs j
      where j.printed_at is null and j.error is null
        and j.created_at > now() - interval '15 minutes'
        and (j.claimed_at is null or j.claimed_at < now() - interval '1 minute')
      order by j.id
      limit 10
      for update skip locked
    )
    update public.print_jobs j set claimed_at = now()
    from waiting where j.id = waiting.id
    returning j.id, j.label, j.ticket;
end;
$$;

-- The helper says how a ticket went: printed, or what stopped it.
create or replace function public.finish_print_job(p_token text, p_id bigint, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.print_helper_ok(p_token) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  update public.print_jobs
  set printed_at = case when p_error is null then now() end,
      error = left(p_error, 300)
  where print_jobs.id = p_id;
end;
$$;

revoke execute on function public.claim_print_jobs(text) from public, authenticated;
revoke execute on function public.finish_print_job(text, bigint, text) from public, authenticated;
grant execute on function public.claim_print_jobs(text) to anon;
grant execute on function public.finish_print_job(text, bigint, text) to anon;

select cron.schedule('print-jobs-cleanup', '47 3 * * *',
  $$delete from public.print_jobs where created_at < now() - interval '7 days'$$);
