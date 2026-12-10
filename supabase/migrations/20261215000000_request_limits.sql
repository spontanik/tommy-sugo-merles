-- Slows down floods of the two public endpoints that cost something each time they're called: order-create (a Yoco
-- checkout and a stock reservation) and site-message (an email). Each accepted request leaves one row; the functions
-- count recent rows before going on. `who` is a hash of the caller's address or email, never the value itself, and rows
-- are deleted after a day. Only the edge functions (service role) touch this table.
create table public.request_hits (
  id bigint generated always as identity primary key,
  kind text not null,
  who text not null,
  at timestamptz not null default now()
);
create index request_hits_recent on public.request_hits (kind, who, at desc);
create index request_hits_at on public.request_hits (at);

alter table public.request_hits enable row level security;
revoke all on public.request_hits from anon, authenticated;

select cron.schedule('request-hits-cleanup', '43 3 * * *',
  $$delete from public.request_hits where at < now() - interval '1 day'$$);
