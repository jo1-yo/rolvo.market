-- Rolvo Market — database. Run the whole file once in the Supabase SQL editor (safe to run again).
--
-- Part 1 · Accounts. Every sign-up (Google, email code, phone code) gets a row in market_profiles; every sign-in a row in
-- market_logins. The site calls market_enter() right after Supabase Auth succeeds (see auth.js → Cloud).
-- Part 2 · Orders and payments, used by the payments function. The prototype still keeps orders in the browser.
--
-- Make yourself an admin after your first sign-in on the admin site (it will refuse you until you do):
--   update market_profiles set role = 'admin' where email = 'you@example.com';

-- ───────────────────────── Part 1 · Accounts ─────────────────────────
create table if not exists market_profiles (
  id uuid primary key references auth.users on delete cascade,
  role text check (role in ('client','creator','admin')),   -- the side the account joined first (set by market_enter); admin only by hand
  email text,
  phone text,
  name text,
  avatar_url text,
  providers text[] not null default '{}',                   -- google | email | phone, every method this account has used
  org text,                                                 -- client: company
  onboarded boolean not null default false,                 -- client: finished the intake; creator: application filled in
  verified boolean not null default false,                  -- set by an admin (market_set_verified)
  profile jsonb not null default '{}',                      -- client: intake answers; creator: handle, tools, categories, ask…
  local_id text,                                            -- id of this account in the browser store / creators.js
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
-- Creator payouts (Stripe Connect). Written only by the payments function; the bank and card details themselves live at Stripe.
alter table market_profiles add column if not exists stripe_account text;          -- acct_…
alter table market_profiles add column if not exists payout_country text;
alter table market_profiles add column if not exists payouts_ready boolean not null default false;
-- One login can be on both sides. is_client / is_creator say which sides the account has entered. The client side keeps
-- org / onboarded / profile / local_id; the creator side has its own three columns, so neither overwrites the other.
alter table market_profiles add column if not exists is_client boolean not null default false;
alter table market_profiles add column if not exists is_creator boolean not null default false;
alter table market_profiles add column if not exists creator_onboarded boolean not null default false;   -- application filled in
alter table market_profiles add column if not exists creator_profile jsonb not null default '{}';        -- handle, tools, categories, ask…
alter table market_profiles add column if not exists creator_local_id text;                               -- id in the browser store / creators.js
-- Accounts made while an account was kept to one side. Safe to run again: each row moves once.
update market_profiles set is_client = true where role = 'client' and not is_client;
update market_profiles
   set is_creator = true, creator_onboarded = onboarded, creator_profile = profile, creator_local_id = local_id,
       onboarded = false, profile = '{}', local_id = null
 where role = 'creator' and not is_creator;
create index if not exists market_profiles_email on market_profiles (email);
create index if not exists market_profiles_local on market_profiles (local_id);
create index if not exists market_profiles_role on market_profiles (role);

create table if not exists market_logins (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  app text not null check (app in ('merchant','creator','admin')),
  provider text not null,
  at timestamptz not null default now()
);
create index if not exists market_logins_user on market_logins (user_id, at desc);

-- A row for every new auth user, filled from what the provider shared.
create or replace function market_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.market_profiles (id, email, phone, name, avatar_url)
  values (new.id, lower(new.email), new.phone,
          coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
          coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists market_new_user on auth.users;
create trigger market_new_user after insert on auth.users for each row execute function market_new_user();

create or replace function market_touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists market_touch on market_profiles;
create trigger market_touch before update on market_profiles for each row execute function market_touch();

create or replace function market_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.market_profiles where id = auth.uid() and role = 'admin')
$$;

-- Called by the site after every sign-in. Signing in on the client site adds the client side to the account, on the creator
-- site the creator side; one login can have both. An admin login stays off the public sites, and nobody becomes an admin
-- through this function.
create or replace function market_enter(p_app text, p_via text default 'email') returns market_profiles
language plpgsql security definer set search_path = public as $$
declare
  p public.market_profiles;
  want text;
  via text := case when p_via in ('google','email','phone') then p_via else 'email' end;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_app not in ('merchant','creator','admin') then raise exception 'unknown app'; end if;
  insert into public.market_profiles (id, email, phone, name, avatar_url)   -- accounts created before this file was run
    select u.id, lower(u.email), u.phone,
           coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
           coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture')
    from auth.users u where u.id = auth.uid()
    on conflict (id) do nothing;
  select * into p from public.market_profiles where id = auth.uid() for update;
  want := case p_app when 'merchant' then 'client' when 'creator' then 'creator' else 'admin' end;
  -- Only the admin console is limited. An admin's own email may also be a client or a creator on the public sites.
  if want = 'admin' and p.role is distinct from 'admin' then raise exception 'wrong_side:%', coalesce(p.role, 'none'); end if;
  if p.role is null then p.role := want; end if;
  update public.market_profiles m
     set role = p.role, last_login_at = now(),
         is_client = m.is_client or p_app = 'merchant',
         is_creator = m.is_creator or p_app = 'creator',
         email = coalesce((select lower(u.email) from auth.users u where u.id = m.id), m.email),
         phone = coalesce((select u.phone from auth.users u where u.id = m.id), m.phone),
         providers = case when via = any (m.providers) then m.providers else m.providers || via end
   where m.id = p.id
   returning m.* into p;
  insert into public.market_logins (user_id, app, provider) values (p.id, p_app, via);
  return p;
end $$;

create or replace function market_set_verified(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.market_is_admin() then raise exception 'admins only'; end if;
  update public.market_profiles set verified = p_on where id = p_user;
end $$;

alter table market_profiles enable row level security;
alter table market_logins enable row level security;
drop policy if exists "own profile or admin" on market_profiles;
create policy "own profile or admin" on market_profiles for select using (id = auth.uid() or market_is_admin());
drop policy if exists "edit own profile" on market_profiles;
create policy "edit own profile" on market_profiles for update using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists "own logins or admin" on market_logins;
create policy "own logins or admin" on market_logins for select using (user_id = auth.uid() or market_is_admin());

-- People edit only their own descriptive fields. Role, verification, email, phone and sign-in history change through the functions above.
revoke all on market_profiles, market_logins from anon, authenticated;
grant select on market_profiles, market_logins to authenticated;
grant update (name, avatar_url, org, onboarded, profile, local_id, creator_onboarded, creator_profile, creator_local_id) on market_profiles to authenticated;
revoke all on function market_enter(text, text), market_set_verified(uuid, boolean), market_is_admin(), market_new_user(), market_touch() from public, anon;
grant execute on function market_enter(text, text), market_set_verified(uuid, boolean), market_is_admin() to authenticated;

-- ───────────────────── Part 2 · Orders and payments ─────────────────────
-- Not used yet: orders agreed in a chat live in market_messages (Part 4) and are paid through Part 7.
create table if not exists market_orders (
  id text primary key,
  client_id uuid references auth.users,
  creator_id text not null,
  title text not null,
  price integer not null check (price > 0),
  deposit_pct integer not null default 30 check (deposit_pct between 0 and 100),
  revisions integer not null default 3,
  status text not null default 'negotiating',
  created_at timestamptz not null default now()
);
create table if not exists market_payments (
  id bigint generated always as identity primary key,
  order_id text not null,
  kind text not null check (kind in ('deposit','balance','refund','release')),
  amount numeric(10,2) not null,
  method text not null check (method in ('card','paypal')),
  ref text unique not null,          -- Stripe PaymentIntent id / PayPal capture id
  mode text not null,                -- test | live
  status text not null,
  created_at timestamptz not null default now()
);
alter table market_orders enable row level security;
alter table market_payments enable row level security;
-- Clients read their own orders and payments; writes go through the service role (the payments function).
drop policy if exists "own orders" on market_orders;
create policy "own orders" on market_orders for select using (client_id = auth.uid());
drop policy if exists "own payments" on market_payments;
create policy "own payments" on market_payments for select using (exists (select 1 from market_orders o where o.id = order_id and o.client_id = auth.uid()));

-- ───────────────────── Part 3 · Chats (real messages) ─────────────────────
-- A chat is one project between a client and a creator. Both sides read it from here, so a message sent on one device shows
-- up on the other (the site listens through Supabase Realtime). Nobody writes these tables directly: every write goes through
-- the functions below, which check who is calling.
--
-- creator_key is the creator's id on the site (creators.js: r_…; a creator who applied: c_…). A chat opened with a creator who
-- has no account yet keeps creator_id empty: the messages are stored and nobody else can read them. The chat is handed to an
-- account only once market_profiles.creator_key says that account speaks for that profile. For crawled profiles (r_…) only an
-- admin can say so (market_confirm_creator): clicking "claim" on the site proves nothing by itself.
alter table market_profiles add column if not exists creator_key text;
create unique index if not exists market_profiles_creator_key on market_profiles (creator_key) where creator_key is not null;

create table if not exists market_chats (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references auth.users on delete cascade,
  creator_key text not null,
  creator_id uuid references auth.users on delete set null,   -- empty until that creator has a confirmed account
  creator_name text,                                           -- as shown on the site when the chat was opened
  title text not null,
  brief text,
  meta jsonb not null default '{}',                            -- category, style, the client's opening offer
  last_text text,
  last_side text,
  last_at timestamptz not null default now(),
  client_read_at timestamptz not null default now(),
  creator_read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists market_chats_client on market_chats (client_id, last_at desc);
create index if not exists market_chats_creator on market_chats (creator_id, last_at desc);
create index if not exists market_chats_waiting on market_chats (creator_key) where creator_id is null;

create table if not exists market_messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,                              -- the order messages were written in
  chat_id uuid not null references market_chats on delete cascade,
  side text not null check (side in ('client','creator','system')),   -- who wrote it; one login can be on both sides, so the side is stored, not guessed
  sender uuid references auth.users on delete set null,
  kind text not null default 'text',
  body text not null default '',
  data jsonb,
  created_at timestamptz not null default clock_timestamp()   -- the real moment, so two messages written in one call keep their order
);
create index if not exists market_messages_chat on market_messages (chat_id, seq);

alter table market_chats enable row level security;
alter table market_messages enable row level security;
drop policy if exists "chat parties or admin" on market_chats;
create policy "chat parties or admin" on market_chats for select
  using (client_id = auth.uid() or creator_id = auth.uid() or market_is_admin());
drop policy if exists "messages of my chats or admin" on market_messages;
create policy "messages of my chats or admin" on market_messages for select
  using (exists (select 1 from market_chats c where c.id = chat_id and (c.client_id = auth.uid() or c.creator_id = auth.uid())) or market_is_admin());
revoke all on market_chats, market_messages from anon, authenticated;
grant select on market_chats, market_messages to authenticated;

-- Hands waiting chats to an account whose creator_key matches, and says so in each chat. Internal: not callable from the site.
create or replace function market_chat_bind(p_user uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare k text; nm text; n integer := 0; r record;
begin
  select creator_key, coalesce(nullif(name, ''), 'The creator') into k, nm from public.market_profiles where id = p_user;
  if k is null then return 0; end if;
  for r in update public.market_chats set creator_id = p_user where creator_id is null and creator_key = k returning id loop
    insert into public.market_messages (chat_id, side, kind, body) values (r.id, 'system', 'system', nm || ' joined Rolvo and can reply now.');
    update public.market_chats set last_at = clock_timestamp() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Called by the creator site after sign-in. A creator who applied on the site (id c_…, made in their own browser) speaks for
-- that id straight away. A crawled profile (r_…) waits for an admin. Returns the confirmed key and how many chats arrived.
create or replace function market_chat_link() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.market_profiles; n integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into p from public.market_profiles where id = auth.uid() for update;
  if p.id is null then raise exception 'no account'; end if;
  if p.creator_key is null and p.is_creator and p.creator_local_id is not null and p.creator_local_id !~ '^r_'
     and not exists (select 1 from public.market_profiles o where o.id <> p.id and (o.creator_key = p.creator_local_id or o.creator_local_id = p.creator_local_id)) then
    update public.market_profiles set creator_key = p.creator_local_id where id = p.id;
    p.creator_key := p.creator_local_id;
  end if;
  n := public.market_chat_bind(p.id);
  return jsonb_build_object('key', p.creator_key, 'claimed', p.creator_local_id, 'linked', n);
end $$;

-- Admin: this account really is that creator profile (p_key), or p_key null to take it back. Chats already handed over stay.
create or replace function market_confirm_creator(p_user uuid, p_key text) returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not public.market_is_admin() then raise exception 'admins only'; end if;
  if p_key is not null and exists (select 1 from public.market_profiles where creator_key = p_key and id <> p_user) then
    raise exception 'another account is already confirmed for this profile';
  end if;
  update public.market_profiles set creator_key = nullif(trim(p_key), '') where id = p_user;
  return public.market_chat_bind(p_user);
end $$;

-- A client opens a project with a creator.
create or replace function market_chat_open(p_creator_key text, p_creator_name text, p_title text, p_brief text, p_meta jsonb default '{}')
returns market_chats
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); c public.market_chats; who uuid; mine text; cname text := left(coalesce(nullif(trim(p_creator_name), ''), 'the creator'), 80);
begin
  if me is null then raise exception 'not signed in'; end if;
  select coalesce(nullif(org, ''), nullif(name, ''), 'A client') into mine from public.market_profiles where id = me and is_client;
  if mine is null then raise exception 'client accounts only'; end if;
  if p_creator_key is null or length(p_creator_key) not between 2 and 80 then raise exception 'unknown creator'; end if;
  if length(coalesce(p_meta, '{}')::text) > 4000 then raise exception 'that is too much detail'; end if;
  if length(trim(coalesce(p_title, ''))) not between 3 and 80 then raise exception 'the project needs a name'; end if;
  if (select count(*) from public.market_chats where client_id = me and created_at > now() - interval '1 day') >= 40 then
    raise exception 'too many new projects today';
  end if;
  select id into who from public.market_profiles where creator_key = p_creator_key;
  insert into public.market_chats (client_id, creator_key, creator_id, creator_name, title, brief, meta, last_text, last_side, creator_read_at)
    values (me, p_creator_key, who, cname, trim(p_title), left(p_brief, 4000), coalesce(p_meta, '{}'), left(p_brief, 200), 'client', null)
    returning * into c;
  insert into public.market_messages (chat_id, side, kind, body) values (c.id, 'system', 'system', mine || ' opened a project with ' || cname || '.');
  if who is null then
    insert into public.market_messages (chat_id, side, kind, body)
      values (c.id, 'system', 'system', cname || ' hasn''t joined Rolvo yet. Messages are saved here and delivered when they join.');
  end if;
  update public.market_chats set client_read_at = clock_timestamp(), last_at = clock_timestamp() where id = c.id returning * into c;
  return c;
end $$;

-- Send a message as one side of a chat.
create or replace function market_chat_send(p_chat uuid, p_side text, p_body text) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; t text := trim(coalesce(p_body, ''));
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_side not in ('client','creator') then raise exception 'unknown side'; end if;
  if not exists (select 1 from public.market_chats where id = p_chat and ((p_side = 'client' and client_id = me) or (p_side = 'creator' and creator_id = me))) then
    raise exception 'not your chat';
  end if;
  if length(t) not between 1 and 4000 then raise exception 'a message is 1 to 4000 characters'; end if;
  if (select count(*) from public.market_messages where sender = me and created_at > now() - interval '1 minute') >= 60 then
    raise exception 'slow down a little';
  end if;
  insert into public.market_messages (chat_id, side, sender, kind, body) values (p_chat, p_side, me, 'text', t) returning * into m;
  update public.market_chats
     set last_text = left(t, 200), last_side = p_side, last_at = m.created_at,
         client_read_at = case when p_side = 'client' then m.created_at else client_read_at end,
         creator_read_at = case when p_side = 'creator' then m.created_at else creator_read_at end
   where id = p_chat;
  return m;
end $$;

-- "I've seen everything in this chat up to now."
create or replace function market_chat_read(p_chat uuid, p_side text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_side = 'client' then update public.market_chats set client_read_at = clock_timestamp() where id = p_chat and client_id = auth.uid();
  elsif p_side = 'creator' then update public.market_chats set creator_read_at = clock_timestamp() where id = p_chat and creator_id = auth.uid();
  end if;
end $$;

-- My chats on one side, newest first, each with the other person's public card and my unread count. 'admin' lists every chat.
create or replace function market_chats_mine(p_side text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); res jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_side not in ('client','creator','admin') then raise exception 'unknown side'; end if;
  if p_side = 'admin' and not public.market_is_admin() then raise exception 'admins only'; end if;
  select coalesce(jsonb_agg(x.j order by x.last_at desc), '[]'::jsonb) into res from (
    select c.last_at, jsonb_build_object(
      'id', c.id, 'creator_key', c.creator_key, 'creator_joined', c.creator_id is not null, 'title', c.title, 'brief', c.brief, 'meta', c.meta,
      'last_text', c.last_text, 'last_side', c.last_side, 'last_at', c.last_at, 'created_at', c.created_at,
      'client_read_at', c.client_read_at, 'creator_read_at', c.creator_read_at,
      'client', jsonb_build_object('id', c.client_id, 'name', cl.name, 'org', cl.org, 'avatar', cl.avatar_url, 'verified', cl.verified, 'website', cl.profile->>'website'),
      'creator', jsonb_build_object('name', coalesce(nullif(cr.name, ''), c.creator_name), 'avatar', cr.avatar_url),
      'unread', (select count(*) from public.market_messages m where m.chat_id = c.id and m.side <> p_side
                   and m.created_at > coalesce(case p_side when 'client' then c.client_read_at when 'creator' then c.creator_read_at end, '-infinity'::timestamptz))
    ) as j
    from public.market_chats c
    left join public.market_profiles cl on cl.id = c.client_id
    left join public.market_profiles cr on cr.id = c.creator_id
    where (p_side = 'client' and c.client_id = me) or (p_side = 'creator' and c.creator_id = me) or p_side = 'admin'
    order by c.last_at desc limit 300) x;
  return res;
end $$;

revoke all on function market_chat_bind(uuid), market_chat_link(), market_confirm_creator(uuid, text), market_chat_open(text, text, text, text, jsonb),
  market_chat_send(uuid, text, text), market_chat_read(uuid, text), market_chats_mine(text) from public, anon;
grant execute on function market_chat_link(), market_confirm_creator(uuid, text), market_chat_open(text, text, text, text, jsonb),
  market_chat_send(uuid, text, text), market_chat_read(uuid, text), market_chats_mine(text) to authenticated;

-- Realtime: the site hears about new messages and chat changes without reloading. Row-level security still decides who hears what.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'market_messages') then
      alter publication supabase_realtime add table public.market_messages;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'market_chats') then
      alter publication supabase_realtime add table public.market_chats;
    end if;
  end if;
end $$;

-- ───────────────────── Part 4 · Order forms in chat ─────────────────────
-- An order form is a message (kind 'offer') either side can send: what is being made, its kind, the agreed price, and how the
-- client will pay (wallet | card | paypal). Its state lives in the message's data: pending → accepted | declined | withdrawn,
-- or superseded when a newer form replaces it. Only the other side can accept or decline; only the sender can withdraw.
create or replace function market_offer_send(p_chat uuid, p_side text, p_title text, p_kind text, p_price integer, p_method text)
returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; t text := trim(coalesce(p_title, ''));
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_side not in ('client','creator') then raise exception 'unknown side'; end if;
  if not exists (select 1 from public.market_chats where id = p_chat and ((p_side = 'client' and client_id = me) or (p_side = 'creator' and creator_id = me))) then
    raise exception 'not your chat';
  end if;
  if length(t) not between 2 and 80 then raise exception 'the order needs a name'; end if;
  if p_price is null or p_price < 1 or p_price > 1000000 then raise exception 'the price is 1 to 1,000,000 dollars'; end if;
  if p_method not in ('wallet','card','paypal') then raise exception 'unknown payment method'; end if;
  if exists (select 1 from public.market_messages where chat_id = p_chat and kind = 'offer' and data->>'status' = 'accepted' and data->>'paid_at' is null) then
    raise exception 'an order form is already accepted in this chat';
  end if;
  update public.market_messages set data = data || '{"status":"superseded"}'::jsonb
   where chat_id = p_chat and kind = 'offer' and data->>'status' = 'pending';
  insert into public.market_messages (chat_id, side, sender, kind, body, data)
    values (p_chat, p_side, me, 'offer', 'Order form · ' || t || ' · $' || p_price,
            jsonb_build_object('title', t, 'kind', left(coalesce(p_kind, ''), 60), 'price', p_price, 'method', p_method, 'status', 'pending'))
    returning * into m;
  update public.market_chats
     set last_text = m.body, last_side = p_side, last_at = m.created_at,
         client_read_at = case when p_side = 'client' then m.created_at else client_read_at end,
         creator_read_at = case when p_side = 'creator' then m.created_at else creator_read_at end
   where id = p_chat;
  return m;
end $$;

-- p_answer: 'accept' or 'decline' (the side that received it), 'withdraw' (the side that sent it), or 'cancel' (either side, on an
-- accepted form nobody has paid yet: otherwise a wrong price or a client who never pays would block the chat for good).
create or replace function market_offer_answer(p_msg uuid, p_side text, p_answer text) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; st text; who text;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_side not in ('client','creator') then raise exception 'unknown side'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null then raise exception 'no such order form'; end if;
  if not exists (select 1 from public.market_chats where id = m.chat_id and ((p_side = 'client' and client_id = me) or (p_side = 'creator' and creator_id = me))) then
    raise exception 'not your chat';
  end if;
  if p_answer = 'cancel' then
    if m.data->>'status' <> 'accepted' or m.data->>'paid_at' is not null then raise exception 'only an accepted order form that isn''t paid can be cancelled'; end if;
  elsif m.data->>'status' <> 'pending' then raise exception 'this order form is no longer open'; end if;
  if p_answer in ('accept','decline') and m.side = p_side then raise exception 'the other side answers an order form'; end if;
  if p_answer = 'withdraw' and m.side <> p_side then raise exception 'only the sender can withdraw'; end if;
  st := case p_answer when 'accept' then 'accepted' when 'decline' then 'declined' when 'withdraw' then 'withdrawn' when 'cancel' then 'cancelled' else null end;
  if st is null then raise exception 'unknown answer'; end if;
  update public.market_messages set data = data || jsonb_build_object('status', st, 'answered_at', clock_timestamp()) where id = p_msg returning * into m;
  who := case p_side when 'client' then 'The client' else 'The creator' end;
  insert into public.market_messages (chat_id, side, kind, body)
    values (m.chat_id, 'system', 'system', who || ' ' || st || ' the order form: ' || (m.data->>'title') || ' · $' || (m.data->>'price') || '.');
  update public.market_chats set last_text = 'Order form ' || st, last_side = p_side, last_at = clock_timestamp() where id = m.chat_id;
  return m;
end $$;

revoke all on function market_offer_send(uuid, text, text, text, integer, text), market_offer_answer(uuid, text, text) from public, anon;
grant execute on function market_offer_send(uuid, text, text, text, integer, text), market_offer_answer(uuid, text, text) to authenticated;

-- ───────────────────── Part 5 · Rolvo Wallet (both sides) ─────────────────────
-- Every account has a wallet, client or creator. A balance is never stored: it is the sum of that account's rows in
-- market_wallet_ledger, one row per top-up, payment, earning or withdrawal.
-- Nobody writes the ledger from the browser. A payment is taken by market_offer_pay, which works the balance out here.
--
-- wallet_mode says what kind of money the wallet holds right now:
--   demo  (default) no payment processor. market_wallet_topup_demo adds pretend funds so the flow can be tried; the site labels
--         every balance and payment as demo. Card and PayPal order forms can be marked paid, also as demo.
--   test  Stripe test keys: top-ups are written by the payments function after Stripe's webhook, with mode 'test'.
--   live  real money: same path with live keys. Demo top-ups are refused, and demo rows no longer count.
-- A balance only ever counts rows of the current mode, so pretend money can't be spent as real money. Change it by hand:
--   update market_settings set value = 'test' where key = 'wallet_mode';
create table if not exists market_settings (key text primary key, value text not null);
insert into market_settings (key, value) values ('wallet_mode', 'demo') on conflict (key) do nothing;
alter table market_settings enable row level security;
revoke all on market_settings from anon, authenticated;

create table if not exists market_wallet_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  amount numeric(12,2) not null check (amount <> 0),          -- + money in, − money out
  kind text not null check (kind in ('topup','order','refund','adjust','earning','payout')),   -- earning / payout: Part 6
  mode text not null check (mode in ('demo','test','live')),
  method text,                                                 -- card | paypal | demo
  ref text,                                                    -- Stripe PaymentIntent / PayPal capture / order form id: one row each
  note text,
  created_at timestamptz not null default clock_timestamp()
);
create unique index if not exists market_wallet_ref on market_wallet_ledger (kind, ref) where ref is not null;
create index if not exists market_wallet_user on market_wallet_ledger (user_id, id desc);
alter table market_wallet_ledger enable row level security;
drop policy if exists "own wallet rows or admin" on market_wallet_ledger;
create policy "own wallet rows or admin" on market_wallet_ledger for select using (user_id = auth.uid() or market_is_admin());
revoke all on market_wallet_ledger from anon, authenticated;
grant select on market_wallet_ledger to authenticated;

-- Rolvo's share of every released payment, in percent. One number, here: update market_settings set value = '10' where key = 'fee_pct';
-- Keep it in step with FEES.commission in store.js (what the site says) and COMMISSION_PCT on the payments function.
insert into market_settings (key, value) values ('fee_pct', '10') on conflict (key) do nothing;
create or replace function market_fee_pct() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select value::numeric from public.market_settings where key = 'fee_pct' and value ~ '^[0-9]+(\.[0-9]+)?$' and value::numeric between 0 and 50), 10)
$$;

create or replace function market_wallet_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.market_settings where key = 'wallet_mode' and value in ('demo','test','live')), 'demo')
$$;

-- What can be withdrawn: money earned from released order forms, less what was already withdrawn, and never more than the balance:
-- earnings that were spent on an order are gone. Money added by card can only be spent. Internal: not callable from the site.
create or replace function market_withdrawable(p_user uuid, p_mode text) returns numeric
language sql stable security definer set search_path = public as $$
  select greatest(least(coalesce(sum(amount) filter (where kind in ('earning','payout')), 0), coalesce(sum(amount), 0)), 0)
    from public.market_wallet_ledger where user_id = p_user and mode = p_mode
$$;

-- My wallet: mode, balance in that mode, and the latest rows.
create or replace function market_wallet() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); md text := public.market_wallet_mode();
begin
  if me is null then raise exception 'not signed in'; end if;
  return jsonb_build_object('mode', md, 'fee_pct', public.market_fee_pct(),
    'balance', (select coalesce(sum(amount), 0) from public.market_wallet_ledger where user_id = me and mode = md),
    'withdrawable', public.market_withdrawable(me, md),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb) from
              (select id, amount, kind, method, note, created_at from public.market_wallet_ledger where user_id = me and mode = md order by id desc limit 50) x));
end $$;

-- Pretend funds, only while the wallet is in demo mode.
create or replace function market_wallet_topup_demo(p_amount integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if public.market_wallet_mode() <> 'demo' then raise exception 'demo funds are switched off'; end if;
  if p_amount is null or p_amount < 1 or p_amount > 20000 then raise exception 'add between 1 and 20,000 dollars'; end if;
  perform pg_advisory_xact_lock(hashtext(me::text));
  if (select coalesce(sum(amount), 0) from public.market_wallet_ledger where user_id = me and mode = 'demo') + p_amount > 100000 then
    raise exception 'that is more demo money than anyone needs';
  end if;
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, note) values (me, p_amount, 'topup', 'demo', 'demo', 'Demo funds');
  return public.market_wallet();
end $$;

-- Marks an order form paid and says so in the chat. Internal: only market_offer_pay and market_card_paid call it, after taking the money.
create or replace function market_offer_mark_paid(p_msg uuid, p_mode text) returns market_messages
language plpgsql security definer set search_path = public as $$
declare m public.market_messages;
begin
  update public.market_messages set data = data || jsonb_build_object('paid_at', clock_timestamp(), 'paid_mode', p_mode) where id = p_msg returning * into m;
  insert into public.market_messages (chat_id, side, kind, body)
    values (m.chat_id, 'system', 'system', case when p_mode = 'live'
      then 'Paid $' || (m.data->>'price') || '. Held by Rolvo until the work is delivered.'
      else 'Paid $' || (m.data->>'price') || ' in ' || p_mode || ' mode. No real money moved.' end);
  update public.market_chats set last_text = 'Order form paid', last_side = 'client', last_at = clock_timestamp() where id = m.chat_id;
  return m;
end $$;

-- The client pays an accepted order form. Wallet: the price is taken from the balance worked out here, never from a number
-- the browser sends. Card / PayPal: only in demo mode, and marked as demo; a real card payment is confirmed by the processor.
create or replace function market_offer_pay(p_msg uuid) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; md text := public.market_wallet_mode(); price numeric(12,2); bal numeric(12,2); how text;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext(me::text));   -- one payment at a time per account, so two taps can't spend the same balance
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null then raise exception 'no such order form'; end if;
  if not exists (select 1 from public.market_chats where id = m.chat_id and client_id = me) then raise exception 'only the client pays'; end if;
  if exists (select 1 from public.market_chats where id = m.chat_id and creator_id = me) then raise exception 'you can''t pay yourself'; end if;
  if m.data->>'status' <> 'accepted' then raise exception 'this order form isn''t accepted'; end if;
  if m.data->>'paid_at' is not null then raise exception 'already paid'; end if;
  price := (m.data->>'price')::numeric; how := m.data->>'method';
  if how = 'wallet' then
    select coalesce(sum(amount), 0) into bal from public.market_wallet_ledger where user_id = me and mode = md;
    if bal < price then raise exception 'not enough in your wallet: add %', to_char(price - bal, 'FM999999990.00'); end if;
    insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note) values (me, -price, 'order', md, 'wallet', m.id::text, m.data->>'title');
  elsif md <> 'demo' then
    raise exception 'card payments are confirmed by the card processor';
  end if;
  m := public.market_offer_mark_paid(p_msg, case when how = 'wallet' then md else 'demo' end);
  return m;
end $$;

revoke all on function market_wallet_mode(), market_wallet(), market_wallet_topup_demo(integer), market_offer_pay(uuid) from public, anon;
revoke all on function market_withdrawable(uuid, text), market_offer_mark_paid(uuid, text) from public, anon, authenticated;
grant execute on function market_wallet(), market_wallet_topup_demo(integer), market_offer_pay(uuid) to authenticated;

-- ───────────────────── Part 6 · Releasing a paid order form, the platform fee, withdrawals ─────────────────────
-- A paid order form is money held by Rolvo: it left the client's wallet and belongs to nobody yet. When the client is happy
-- with the work they release it. The creator's wallet gets the price minus Rolvo's fee (market_fee_pct, 10%), and the fee is
-- written to market_fees. The fee is the only money Rolvo earns: adding funds costs the payer the card processing fee at cost,
-- and clients pay no subscription.
--
-- A creator takes earnings out with market_payout_request. That writes a 'payout' row (the money leaves the wallet at once) and
-- an admin sends it by hand (Stripe Connect transfer, or another route for countries Stripe can't pay) until payouts are
-- automatic. Only earnings can be withdrawn: money added by card can be spent on Rolvo but never cashed out.
-- A table made by an older run of this file has the old list of kinds: widen it.
alter table market_wallet_ledger drop constraint if exists market_wallet_ledger_kind_check;
alter table market_wallet_ledger add constraint market_wallet_ledger_kind_check check (kind in ('topup','order','refund','adjust','earning','payout'));

create table if not exists market_fees (
  id bigint generated always as identity primary key,
  msg_id uuid not null unique references market_messages on delete restrict,   -- the order form the fee came from: one fee each
  chat_id uuid not null,
  price numeric(12,2) not null,
  fee numeric(12,2) not null,
  mode text not null check (mode in ('demo','test','live')),
  created_at timestamptz not null default clock_timestamp()
);
alter table market_fees enable row level security;
drop policy if exists "fees: admin" on market_fees;
create policy "fees: admin" on market_fees for select using (market_is_admin());
revoke all on market_fees from anon, authenticated;
grant select on market_fees to authenticated;

-- The client releases a paid order form to the creator.
create or replace function market_offer_release(p_msg uuid) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; c public.market_chats; price numeric(12,2); fee numeric(12,2); pct numeric := public.market_fee_pct(); md text;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null then raise exception 'no such order form'; end if;
  select * into c from public.market_chats where id = m.chat_id;
  if c.client_id is distinct from me then raise exception 'only the client releases a payment'; end if;
  if m.data->>'paid_at' is null then raise exception 'this order form isn''t paid'; end if;
  if m.data->>'released_at' is not null then raise exception 'already released'; end if;
  if m.data->>'refunded_at' is not null then raise exception 'this order form was refunded'; end if;
  if c.creator_id is null then raise exception 'the creator hasn''t joined Rolvo yet, so the money stays held'; end if;
  if c.creator_id = me then raise exception 'you can''t release a payment to yourself'; end if;
  price := (m.data->>'price')::numeric; md := m.data->>'paid_mode';
  -- a card payment taken back (refund or dispute) leaves the client's wallet below zero: the money isn't there to pass on
  if (select coalesce(sum(amount), 0) from public.market_wallet_ledger where user_id = me and mode = md) < 0 then
    raise exception 'a card payment on your account was returned, so releases are paused: contact Rolvo';
  end if;
  fee := round(price * pct / 100, 2);
  -- the unique index on (kind, ref) makes a second earning for the same order form impossible
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note) values (c.creator_id, price - fee, 'earning', md, 'wallet', m.id::text, m.data->>'title');
  insert into public.market_fees (msg_id, chat_id, price, fee, mode) values (m.id, m.chat_id, price, fee, md);
  update public.market_messages
     set data = data || jsonb_build_object('released_at', clock_timestamp(), 'fee', fee, 'net', price - fee)
   where id = p_msg returning * into m;
  insert into public.market_messages (chat_id, side, kind, body)
    values (m.chat_id, 'system', 'system', 'Released $' || (m.data->>'price') || '. $' || to_char(price - fee, 'FM999999990.00') || ' goes to the creator''s wallet after the '
      || trim(to_char(pct, 'FM990.99'), '.') || '% platform fee.' || case when md = 'live' then '' else ' ' || initcap(md) || ' mode: no real money moved.' end);
  update public.market_chats set last_text = 'Payment released', last_side = 'client', last_at = clock_timestamp() where id = m.chat_id;
  return m;
end $$;

-- A creator asks for earnings to be sent to them. Smallest request: 25 dollars, so the fee kept always covers what a payout costs.
create or replace function market_payout_request(p_amount numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); md text := public.market_wallet_mode(); can numeric(12,2); amt numeric(12,2) := round(p_amount, 2);
begin
  if me is null then raise exception 'not signed in'; end if;
  if amt is null or amt < 25 then raise exception 'the smallest withdrawal is 25 dollars'; end if;
  perform pg_advisory_xact_lock(hashtext(me::text));
  can := public.market_withdrawable(me, md);
  if can < amt then raise exception 'you can withdraw up to %', to_char(can, 'FM999999990.00'); end if;
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, note) values (me, -amt, 'payout', md, 'manual', 'Withdrawal requested');
  return public.market_wallet();
end $$;

revoke all on function market_fee_pct(), market_offer_release(uuid), market_payout_request(numeric) from public, anon;
grant execute on function market_offer_release(uuid), market_payout_request(numeric) to authenticated;

-- ───────────────────── Part 7 · Real card payments, delivery, refunds, the payout queue ─────────────────────
-- Card money reaches the ledger in one place: market_card_paid, called by the payments function after Stripe's signed webhook.
-- Everything marked "service role" below can only be called with the service key, which lives in that function and nowhere else.
alter table market_wallet_ledger add column if not exists source_ref text;   -- on a refund or dispute row: the PaymentIntent it takes back
create index if not exists market_wallet_source on market_wallet_ledger (source_ref) where source_ref is not null;

-- One row per card form opened. It exists to stop stolen-card testing: someone running many cards through a fresh account.
create table if not exists market_card_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists market_card_attempts_user on market_card_attempts (user_id, created_at desc);
alter table market_card_attempts enable row level security;
revoke all on market_card_attempts from anon, authenticated;

-- Service role. Before a PaymentIntent is made: is this person allowed to pay, and how much? For an order form the price comes
-- from the form itself. Returns the wallet mode too, so the function can refuse when its Stripe keys are for another mode.
create or replace function market_card_begin(p_user uuid, p_msg uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.market_messages; c public.market_chats;
begin
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  if not exists (select 1 from public.market_profiles where id = p_user) then raise exception 'no account'; end if;
  if (select count(*) from public.market_card_attempts where user_id = p_user and created_at > now() - interval '1 hour') >= 10
     or (select count(*) from public.market_card_attempts where user_id = p_user and created_at > now() - interval '1 day') >= 30 then
    raise exception 'too many payment attempts: try again later';
  end if;
  if p_msg is not null then
    select * into m from public.market_messages where id = p_msg and kind = 'offer';
    select * into c from public.market_chats where id = m.chat_id;
    if c.id is null or c.client_id <> p_user then raise exception 'only the client pays'; end if;
    if c.creator_id = p_user then raise exception 'you can''t pay yourself'; end if;
    if m.data->>'status' <> 'accepted' then raise exception 'this order form isn''t accepted'; end if;
    if m.data->>'paid_at' is not null then raise exception 'already paid'; end if;
  end if;
  insert into public.market_card_attempts (user_id) values (p_user);
  return jsonb_build_object('mode', public.market_wallet_mode(), 'price', (m.data->>'price')::numeric, 'title', m.data->>'title');
end $$;

-- Service role. Stripe collected p_amount (the card fee is already taken off). It is always credited to the payer's wallet first,
-- then spent on the order form if that is still waiting for exactly this. If the form was cancelled or paid meanwhile, the money
-- simply stays in the wallet: nothing is lost and nothing is paid twice. A repeated webhook does nothing.
create or replace function market_card_paid(p_user uuid, p_msg uuid, p_amount numeric, p_ref text, p_mode text) returns text
language plpgsql security definer set search_path = public as $$
declare m public.market_messages; n bigint; price numeric(12,2);
begin
  if p_amount is null or p_amount <= 0 or p_ref is null or p_mode not in ('test','live') then raise exception 'bad payment'; end if;
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note)
    values (p_user, p_amount, 'topup', p_mode, 'card', p_ref, 'Added funds') on conflict (kind, ref) where ref is not null do nothing returning id into n;
  if n is null then return 'duplicate'; end if;
  if p_msg is null then return 'wallet'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  price := (m.data->>'price')::numeric;
  if m.id is null or m.data->>'status' <> 'accepted' or m.data->>'paid_at' is not null or price > p_amount or p_mode <> public.market_wallet_mode()
     or not exists (select 1 from public.market_chats where id = m.chat_id and client_id = p_user) then return 'wallet'; end if;
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note) values (p_user, -price, 'order', p_mode, 'card', m.id::text, m.data->>'title');
  perform public.market_offer_mark_paid(p_msg, p_mode);
  return 'order';
end $$;

-- Service role. Stripe took card money back: a refund made in the Stripe dashboard (p_total = refunded so far on that payment) or a
-- dispute. The wallet loses the same money, never more than was credited, so refunded money can't also be spent.
create or replace function market_card_returned(p_pi text, p_kind text, p_total numeric, p_ref text) returns text
language plpgsql security definer set search_path = public as $$
declare t public.market_wallet_ledger; remaining numeric(12,2); take numeric(12,2);
begin
  select * into t from public.market_wallet_ledger where kind = 'topup' and ref = p_pi;
  if t.id is null then return 'unknown'; end if;   -- not a Rolvo payment
  perform pg_advisory_xact_lock(hashtext(t.user_id::text));
  if p_kind = 'dispute_won' then
    select -amount into take from public.market_wallet_ledger where kind = 'adjust' and ref = p_ref and source_ref = p_pi;
    if take is null then return 'unknown'; end if;
    insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, source_ref, note)
      values (t.user_id, take, 'adjust', t.mode, 'card', p_ref || ':won', p_pi, 'Card dispute won') on conflict (kind, ref) where ref is not null do nothing;
    return 'ok';
  end if;
  select t.amount + coalesce(sum(amount), 0) into remaining from public.market_wallet_ledger where kind = 'adjust' and source_ref = p_pi;
  if p_kind = 'refund' then
    select least(p_total, t.amount) + coalesce(sum(amount), 0) into take from public.market_wallet_ledger where kind = 'adjust' and source_ref = p_pi and note = 'Refunded to card';
  elsif p_kind = 'dispute' then take := p_total;
  else raise exception 'unknown kind'; end if;
  take := least(take, remaining);
  if take <= 0 then return 'nothing'; end if;
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, source_ref, note)
    values (t.user_id, -take, 'adjust', t.mode, 'card', p_ref, p_pi, case p_kind when 'refund' then 'Refunded to card' else 'Card dispute' end)
    on conflict (kind, ref) where ref is not null do nothing;
  return 'ok';
end $$;

-- The creator delivers a paid order form: a link to the finished film and an optional note. Delivering again replaces the link.
create or replace function market_offer_deliver(p_msg uuid, p_url text, p_note text default null) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; u text := trim(coalesce(p_url, '')); v integer;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null or not exists (select 1 from public.market_chats where id = m.chat_id and creator_id = me) then raise exception 'only the creator delivers'; end if;
  if m.data->>'paid_at' is null then raise exception 'this order form isn''t paid yet'; end if;
  if coalesce(m.data->>'released_at', m.data->>'refunded_at') is not null then raise exception 'this order form is closed'; end if;
  if u !~* '^https?://[^[:space:]<>"]+\.[^[:space:]<>"]+$' or length(u) > 1000 then raise exception 'that doesn''t look like a web address'; end if;
  v := coalesce((m.data->>'version')::integer, 0) + 1;
  update public.market_messages
     set data = (data - 'changes_at') || jsonb_build_object('delivered_at', clock_timestamp(), 'delivery_url', u, 'delivery_note', left(trim(coalesce(p_note, '')), 1000), 'version', v)
   where id = p_msg returning * into m;
  insert into public.market_messages (chat_id, side, kind, body) values (m.chat_id, 'system', 'system', 'Version ' || v || ' delivered. The client can release the payment or ask for changes.');
  update public.market_chats set last_text = 'Version ' || v || ' delivered', last_side = 'creator', last_at = clock_timestamp() where id = m.chat_id;
  return m;
end $$;

-- The client asks for changes to a delivery. What to change goes into the chat as their message.
create or replace function market_offer_changes(p_msg uuid, p_note text) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; t text := trim(coalesce(p_note, ''));
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null or not exists (select 1 from public.market_chats where id = m.chat_id and client_id = me) then raise exception 'only the client asks for changes'; end if;
  if m.data->>'delivered_at' is null or coalesce(m.data->>'released_at', m.data->>'refunded_at') is not null then raise exception 'there is no open delivery'; end if;
  if length(t) not between 1 and 2000 then raise exception 'say what to change, in up to 2000 characters'; end if;
  update public.market_messages set data = data || jsonb_build_object('changes_at', clock_timestamp()) where id = p_msg returning * into m;
  perform public.market_chat_send(m.chat_id, 'client', t);
  return m;
end $$;

-- Money held for an order form goes back to the client's wallet. The creator can do it (they can't or won't deliver), or an admin
-- after looking at a dispute. Sending it on to the card is a refund in the Stripe dashboard, which market_card_returned then books.
create or replace function market_offer_refund(p_msg uuid) returns market_messages
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.market_messages; c public.market_chats; by_admin boolean;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into m from public.market_messages where id = p_msg and kind = 'offer' for update;
  if m.id is null then raise exception 'no such order form'; end if;
  select * into c from public.market_chats where id = m.chat_id;
  by_admin := c.creator_id is distinct from me;
  if by_admin and not public.market_is_admin() then raise exception 'only the creator or Rolvo can refund'; end if;
  if m.data->>'paid_at' is null then raise exception 'this order form isn''t paid'; end if;
  if m.data->>'released_at' is not null then raise exception 'already released'; end if;
  if m.data->>'refunded_at' is not null then raise exception 'already refunded'; end if;
  -- only money that really left the wallet goes back (a demo card form never took any)
  insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note)
    select user_id, -amount, 'refund', mode, method, ref, note from public.market_wallet_ledger where kind = 'order' and ref = m.id::text;
  update public.market_messages set data = data || jsonb_build_object('refunded_at', clock_timestamp()) where id = p_msg returning * into m;
  insert into public.market_messages (chat_id, side, kind, body)
    values (m.chat_id, 'system', 'system', case when by_admin then 'Rolvo' else 'The creator' end || ' refunded $' || (m.data->>'price') || ' to the client''s wallet.');
  update public.market_chats set last_text = 'Order form refunded', last_side = 'creator', last_at = clock_timestamp() where id = m.chat_id;
  return m;
end $$;

-- Withdrawals are sent by hand. This is the record of what happened to each request: sent, or returned to the creator's wallet.
create table if not exists market_payout_status (
  ledger_id bigint primary key references market_wallet_ledger on delete restrict,
  status text not null check (status in ('sent','returned')),
  ref text,                                                    -- the transfer's reference at the bank or Stripe
  by_admin uuid,
  at timestamptz not null default clock_timestamp()
);
alter table market_payout_status enable row level security;
revoke all on market_payout_status from anon, authenticated;

create or replace function market_payout_settle(p_id bigint, p_status text, p_ref text default null) returns void
language plpgsql security definer set search_path = public as $$
declare r public.market_wallet_ledger;
begin
  if not public.market_is_admin() then raise exception 'admins only'; end if;
  if p_status not in ('sent','returned') then raise exception 'sent or returned'; end if;
  select * into r from public.market_wallet_ledger where id = p_id and kind = 'payout' and amount < 0;
  if r.id is null then raise exception 'no such withdrawal'; end if;
  insert into public.market_payout_status (ledger_id, status, ref, by_admin) values (p_id, p_status, left(p_ref, 200), auth.uid());   -- the key allows one answer per request
  if p_status = 'returned' then
    insert into public.market_wallet_ledger (user_id, amount, kind, mode, method, ref, note) values (r.user_id, -r.amount, 'payout', r.mode, 'manual', 'returned:' || r.id, 'Withdrawal returned');
  end if;
end $$;

-- Admin: the money page. Totals in the current mode, order forms being held, withdrawals waiting, the latest ledger rows.
create or replace function market_admin_money() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare md text := public.market_wallet_mode();
begin
  if not public.market_is_admin() then raise exception 'admins only'; end if;
  return jsonb_build_object('mode', md,
    'paid_in', (select coalesce(sum(amount), 0) from public.market_wallet_ledger where mode = md and method = 'card' and kind in ('topup','adjust')),
    'wallets', (select coalesce(sum(amount), 0) from public.market_wallet_ledger where mode = md),
    'fees', (select coalesce(sum(fee), 0) from public.market_fees where mode = md),
    'held', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'title', m.data->>'title', 'price', (m.data->>'price')::numeric, 'paid_at', m.data->>'paid_at',
               'delivered_at', m.data->>'delivered_at', 'changes_at', m.data->>'changes_at', 'client', cl.email, 'creator', cr.email) order by m.data->>'paid_at'), '[]'::jsonb)
               from public.market_messages m join public.market_chats c on c.id = m.chat_id
               left join public.market_profiles cl on cl.id = c.client_id left join public.market_profiles cr on cr.id = c.creator_id
              where m.kind = 'offer' and m.data->>'paid_mode' = md and m.data->>'released_at' is null and m.data->>'refunded_at' is null),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'amount', -l.amount, 'at', l.created_at, 'email', p.email, 'name', p.name, 'status', s.status, 'ref', s.ref) order by l.id desc), '[]'::jsonb)
               from public.market_wallet_ledger l left join public.market_payout_status s on s.ledger_id = l.id left join public.market_profiles p on p.id = l.user_id
              where l.mode = md and l.kind = 'payout' and l.amount < 0),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb) from
              (select l.id, l.created_at, l.kind, l.amount, l.method, l.ref, l.note, p.email from public.market_wallet_ledger l left join public.market_profiles p on p.id = l.user_id
                where l.mode = md order by l.id desc limit 200) x));
end $$;

revoke all on function market_card_begin(uuid, uuid), market_card_paid(uuid, uuid, numeric, text, text), market_card_returned(text, text, numeric, text) from public, anon, authenticated;
grant execute on function market_card_begin(uuid, uuid), market_card_paid(uuid, uuid, numeric, text, text), market_card_returned(text, text, numeric, text) to service_role;
revoke all on function market_offer_deliver(uuid, text, text), market_offer_changes(uuid, text), market_offer_refund(uuid), market_payout_settle(bigint, text, text), market_admin_money() from public, anon;
grant execute on function market_offer_deliver(uuid, text, text), market_offer_changes(uuid, text), market_offer_refund(uuid), market_payout_settle(bigint, text, text), market_admin_money() to authenticated;

-- ───────────────────── Part 8 · Hardening ─────────────────────
-- Supabase grants new tables and functions to the site's roles by default; row-level security was the only thing in the way here.
revoke all on market_orders, market_payments from anon, authenticated;
grant select on market_orders, market_payments to authenticated;
revoke all on function market_chat_bind(uuid), market_new_user(), market_touch() from authenticated;
-- Money records outlive the account: an account with wallet rows can't be deleted by accident.
alter table market_wallet_ledger drop constraint if exists market_wallet_ledger_user_id_fkey;
alter table market_wallet_ledger add constraint market_wallet_ledger_user_id_fkey foreign key (user_id) references auth.users on delete restrict;
-- The fields people write themselves have a size limit. "not valid": rows already stored are not checked now.
alter table market_profiles drop constraint if exists market_profiles_sizes;
alter table market_profiles add constraint market_profiles_sizes check (
  length(coalesce(name, '')) <= 200 and length(coalesce(org, '')) <= 200 and length(coalesce(avatar_url, '')) <= 2000
  and length(coalesce(local_id, '')) <= 80 and length(coalesce(creator_local_id, '')) <= 80
  and length(profile::text) <= 100000 and length(creator_profile::text) <= 100000) not valid;
