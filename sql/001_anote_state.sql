-- ANOTE OFFICIAL persistent store — run ONCE in the Supabase SQL Editor
-- (Dashboard -> SQL Editor -> New query -> paste this whole file -> Run).
-- Safe to re-run: every statement is idempotent and the seed insert never
-- overwrites existing orders/wallets.
--
-- One JSONB row holds the whole app state { orders, wallets, deposits }
-- (logic.js already works on that single state object). `version` is the
-- compare-and-swap counter store.js uses so two serverless instances can
-- never silently overwrite each other's wallet/order updates.
--
-- Table is in `public` on purpose: PostgREST (the REST API store.js calls
-- with plain fetch) exposes `public` by default; a custom schema would
-- need an extra "Exposed schemas" setting in the dashboard.
-- If ANOTE_SUPABASE_TABLE is set to something else in Vercel env, rename
-- anote_state below to match before running.

create table if not exists public.anote_state (
  id text primary key check (id = 'main'),
  state jsonb not null default '{"orders":[],"wallets":{},"deposits":[]}'::jsonb,
  version bigint not null default 1 check (version >= 1),
  updated_at timestamptz not null default now()
);

-- Lock it down: RLS on with NO policies, and no grants for the public API
-- roles. Only the service_role key (server-side env only, bypasses RLS)
-- can read or write. New Supabase tables need this explicit grant or the
-- API role gets "permission denied for table".
alter table public.anote_state enable row level security;
revoke all on table public.anote_state from anon, authenticated;
grant all on table public.anote_state to service_role;

-- Seed the single state row (no-op if it already exists).
insert into public.anote_state (id, state, version)
values ('main', '{"orders":[],"wallets":{},"deposits":[]}'::jsonb, 1)
on conflict (id) do nothing;
