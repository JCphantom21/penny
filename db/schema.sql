create schema if not exists penny;
revoke all on schema penny from public, anon, authenticated;
create table penny.config (id boolean primary key default true check(id), gateway_hash text not null);
create table penny.customers (id uuid primary key default gen_random_uuid(), token_hash text unique not null, referral_code text unique not null default encode(extensions.gen_random_bytes(9),'hex'), referred_by uuid references penny.customers(id), reward_earned boolean not null default false, memory text not null default '', created_at timestamptz default now(), expires_at timestamptz default now()+interval '30 days');
create table penny.cards (id int primary key check(id between 1 and 5), code text unique not null, enabled boolean not null default true);
create table penny.reservations (id uuid primary key default gen_random_uuid(), customer_id uuid unique not null references penny.customers(id), card_id int unique not null references penny.cards(id), status text not null check(status in ('reserved','paid','fulfilled')), price_cents int not null default 1840 check(price_cents in(1840,1740)), refund_cents int not null default 0 check(refund_cents in(0,100)), expires_at timestamptz default now()+interval '15 minutes', created_at timestamptz default now());
create table penny.messages (id bigint generated always as identity primary key, customer_id uuid not null references penny.customers(id), role text not null check(role in('user','assistant')), content text not null check(length(content)<=4000), created_at timestamptz default now());
create table penny.limits (key text primary key, hits int not null, bucket timestamptz not null);
alter table penny.config enable row level security;
alter table penny.customers enable row level security;
alter table penny.cards enable row level security;
alter table penny.reservations enable row level security;
alter table penny.messages enable row level security;
alter table penny.limits enable row level security;
insert into penny.cards(id,code) select n,'DEMO-SUBWAY-'||encode(extensions.gen_random_bytes(12),'hex') from generate_series(1,5) n;
create or replace function public.penny_api(gateway text, token text, action text, payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare c penny.customers; reservation_record penny.reservations; card int; result jsonb; k text; n int; ref uuid;
begin
 if not exists(select 1 from penny.config where gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex')) then raise exception 'Unauthorized'; end if;
 -- Serialize capacity, referral rewards, and checkout; five-card demo keeps transactions small.
 perform pg_advisory_xact_lock(7283901);
 delete from penny.reservations where status='reserved' and expires_at<now();
 if action='limit' then
  k:=payload->>'key';
  insert into penny.limits(key,hits,bucket) values(k,1,date_trunc('hour',now())) on conflict(key) do update set hits=case when penny.limits.bucket=date_trunc('hour',now()) then penny.limits.hits+1 else 1 end,bucket=date_trunc('hour',now()) returning hits into n;
  return jsonb_build_object('allowed',n<=(payload->>'max')::int);
 end if;
 if action='admin' then
  return jsonb_build_object('reservations',coalesce((select jsonb_agg(to_jsonb(x)) from (select r.*,customer_alias.referral_code from penny.reservations r join penny.customers customer_alias on customer_alias.id=r.customer_id order by created_at desc) x),'[]'::jsonb),'cards',(select jsonb_agg(jsonb_build_object('id',id,'enabled',enabled,'assigned',exists(select 1 from penny.reservations r where r.card_id=cards.id))) from penny.cards));
 elsif action='fulfill' then
  update penny.reservations set status='fulfilled' where id=(payload->>'id')::uuid and status='paid';
  if not found then raise exception 'Only paid reservations can be fulfilled'; end if;
  return '{"ok":true}';
 elsif action='inventory' then
  if exists(select 1 from penny.reservations where card_id=(payload->>'id')::int) then raise exception 'An assigned card cannot be changed'; end if;
  update penny.cards set enabled=(payload->>'enabled')::boolean where id=(payload->>'id')::int;
  return '{"ok":true}';
 end if;
 if length(token)<40 then raise exception 'Invalid session'; end if;
 select * into c from penny.customers where token_hash=encode(extensions.digest(token,'sha256'),'hex') and expires_at>now();
 if action='session' and c.id is null then
  select id into ref from penny.customers where referral_code=payload->>'ref' and expires_at>now();
  insert into penny.customers(token_hash,referred_by) values(encode(extensions.digest(token,'sha256'),'hex'),ref) returning * into c;
 end if;
 if c.id is null then raise exception 'Session expired'; end if;
 if action='memory' then
  update penny.customers set memory=left(payload->>'memory',1000) where id=c.id;
 elsif action='message' then
  insert into penny.messages(customer_id,role,content) values(c.id,payload->>'role',left(payload->>'content',4000));
 elsif action='reserve' then
  select * into reservation_record from penny.reservations where customer_id=c.id;
  if reservation_record.id is null then
   select id into card from penny.cards where enabled and not exists(select 1 from penny.reservations where card_id=cards.id) order by id limit 1;
   if card is null then raise exception 'This group is full. No cards remain.'; end if;
   insert into penny.reservations(customer_id,card_id,status,price_cents) values(c.id,card,'reserved',case when c.reward_earned then 1740 else 1840 end);
  end if;
 elsif action='cancel' then
  delete from penny.reservations where customer_id=c.id and status='reserved';
 elsif action='checkout' then
  update penny.reservations set status='paid',expires_at=null,price_cents=case when c.reward_earned then 1740 else 1840 end where customer_id=c.id and status='reserved' returning * into reservation_record;
  if reservation_record.id is null and not exists(select 1 from penny.reservations where customer_id=c.id and status in('paid','fulfilled')) then raise exception 'Reserve a card before checkout'; end if;
  if reservation_record.id is not null and c.referred_by is not null then
   update penny.customers set reward_earned=true where id=c.referred_by and not reward_earned;
   if found then
    update penny.reservations set price_cents=case when status='reserved' then 1740 else price_cents end,refund_cents=case when status in('paid','fulfilled') and price_cents=1840 then 100 else 0 end where customer_id=c.referred_by;
   end if;
  end if;
 elsif action not in ('session','state') then raise exception 'Unknown action';
 end if;
 select jsonb_build_object('remaining',(select count(*) from penny.cards where enabled and not exists(select 1 from penny.reservations where card_id=cards.id)), 'capacity',5,'priceCents',case when c.reward_earned then 1740 else 1840 end,'rewardEarned',c.reward_earned,'referralCode',c.referral_code,'memory',c.memory,'reservation',(select to_jsonb(r) - 'customer_id' from penny.reservations r where customer_id=c.id),'giftCard',(select cards.code from penny.cards cards join penny.reservations r on r.card_id=cards.id where r.customer_id=c.id and r.status='fulfilled'),'messages',coalesce((select jsonb_agg(to_jsonb(m) order by id) from (select id,role,content from penny.messages where customer_id=c.id order by id desc limit 20)m),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.penny_api(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.penny_api(text,text,text,jsonb) to anon;
