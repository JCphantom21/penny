-- Additive extension: existing Penny tables, RPC, reservations and wallet remain intact.
create table penny.email_profiles (
 customer_id uuid primary key references penny.customers(id),
 email text, verified_at timestamptz,
 pending_email text, challenge_hash text, challenge_expires_at timestamptz,
 challenge_sent_at timestamptz, attempts int not null default 0
);
create table penny.email_deliveries (
 id uuid primary key default gen_random_uuid(),
 reservation_id uuid unique references penny.reservations(id),
 dedupe_key text unique not null,
 kind text not null check(kind in ('test','fulfillment')),
 recipient text not null, sender text not null,
 redemption text not null, redemption_kind text not null check(redemption_kind in ('code','link')),
 status text not null default 'sending' check(status in ('sending','pending','delivered','failed','unknown')),
 provider_id text, provider_status text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index penny_email_redemption_unique on penny.email_deliveries(redemption) where kind='fulfillment';
alter table penny.email_profiles enable row level security;
alter table penny.email_deliveries enable row level security;
revoke all on penny.email_profiles,penny.email_deliveries from public,anon,authenticated;
create function public.penny_email_api(gateway text,token text,action text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare customer_uuid uuid; profile penny.email_profiles; job penny.email_deliveries; reservation_row penny.reservations; test_passed boolean; address text;
begin
 if not exists(select 1 from penny.config where gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex')) then raise exception 'Unauthorized'; end if;
 perform pg_advisory_xact_lock(7283901);
 select exists(select 1 from penny.email_deliveries where kind='test' and status='delivered') into test_passed;
 if action='admin' then
  return jsonb_build_object('testPassed',test_passed,'deliveries',coalesce((select jsonb_agg(to_jsonb(d) - 'redemption' order by created_at desc) from penny.email_deliveries d),'[]'::jsonb),'customers',coalesce((select jsonb_agg(jsonb_build_object('reservationId',r.id,'email',p.email,'verified',p.verified_at is not null)) from penny.reservations r left join penny.email_profiles p on p.customer_id=r.customer_id),'[]'::jsonb));
 elsif action='test_claim' then
  address:=payload->>'email';
  select * into job from penny.email_deliveries where dedupe_key='test:'||address;
  if job.id is not null then return jsonb_build_object('send',false,'job',to_jsonb(job)); end if;
  insert into penny.email_deliveries(dedupe_key,kind,recipient,sender,redemption,redemption_kind)
  values('test:'||address,'test',address,payload->>'sender','DEMO-PENNY-EMAIL-TEST','code') returning * into job;
  return jsonb_build_object('send',true,'job',to_jsonb(job));
 elsif action='claim' then
  if not test_passed then raise exception 'Complete the administrator test email first'; end if;
  select * into reservation_row from penny.reservations where id=(payload->>'reservationId')::uuid and status in('paid','fulfilled');
  if reservation_row.id is null then raise exception 'A completed simulated checkout is required'; end if;
  select * into profile from penny.email_profiles where customer_id=reservation_row.customer_id;
  if profile.verified_at is null or profile.email is null then raise exception 'The customer must verify their email first'; end if;
  select * into job from penny.email_deliveries where reservation_id=reservation_row.id;
  if job.id is not null then return jsonb_build_object('send',false,'job',to_jsonb(job)); end if;
  if length(payload->>'redemption') not between 1 and 2000 or payload->>'kind' not in ('code','link') then raise exception 'Invalid demo redemption'; end if;
  insert into penny.email_deliveries(reservation_id,dedupe_key,kind,recipient,sender,redemption,redemption_kind)
  values(reservation_row.id,'reservation:'||reservation_row.id,'fulfillment',profile.email,payload->>'sender',payload->>'redemption',payload->>'kind') returning * into job;
  return jsonb_build_object('send',true,'job',to_jsonb(job));
 elsif action='job' then
  select * into job from penny.email_deliveries where id=(payload->>'id')::uuid;
  if job.id is null then raise exception 'Delivery not found'; end if;
  return to_jsonb(job);
 elsif action='result' then
  select * into job from penny.email_deliveries where id=(payload->>'id')::uuid for update;
  if job.id is null then raise exception 'Delivery not found'; end if;
  if job.status='delivered' then return to_jsonb(job) - 'redemption'; end if;
  update penny.email_deliveries set status=payload->>'status',provider_id=coalesce(provider_id,payload->>'providerId'),provider_status=left(payload->>'providerStatus',100),updated_at=now() where id=job.id returning * into job;
  if job.status='delivered' and job.reservation_id is not null then
   update penny.cards set code=job.redemption where id=(select card_id from penny.reservations where id=job.reservation_id);
   update penny.reservations set status='fulfilled' where id=job.reservation_id;
  end if;
  return to_jsonb(job) - 'redemption';
 end if;
 select id into customer_uuid from penny.customers where token_hash=encode(extensions.digest(token,'sha256'),'hex') and expires_at>now();
 if customer_uuid is null then raise exception 'Session expired'; end if;
 select * into profile from penny.email_profiles where customer_id=customer_uuid;
 if action='request_verification' then
  if not test_passed then raise exception 'Email delivery is waiting for the administrator test'; end if;
  if not exists(select 1 from penny.reservations where customer_id=customer_uuid and status in('paid','fulfilled')) then raise exception 'Complete simulated checkout before verifying email'; end if;
  if exists(select 1 from penny.email_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=customer_uuid) then raise exception 'Email is locked to the fulfillment already started'; end if;
  if profile.challenge_sent_at>now()-interval '60 seconds' then raise exception 'Wait one minute before requesting another code'; end if;
  insert into penny.email_profiles(customer_id,pending_email,challenge_hash,challenge_expires_at,challenge_sent_at,attempts)
  values(customer_uuid,payload->>'email',payload->>'challengeHash',now()+interval '10 minutes',now(),0)
  on conflict(customer_id) do update set pending_email=excluded.pending_email,challenge_hash=excluded.challenge_hash,challenge_expires_at=excluded.challenge_expires_at,challenge_sent_at=excluded.challenge_sent_at,attempts=0;
  return '{"ok":true}';
 elsif action='verify' then
  if exists(select 1 from penny.email_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=customer_uuid) then return '{"verified":false}'; end if;
  if profile.challenge_hash is null or profile.challenge_expires_at<=now() or profile.attempts>=5 then return '{"verified":false}'; end if;
  update penny.email_profiles set attempts=attempts+1 where customer_id=customer_uuid;
  if profile.challenge_hash is distinct from encode(extensions.digest(token||profile.pending_email||(payload->>'code'),'sha256'),'hex') then return '{"verified":false}'; end if;
  update penny.email_profiles set email=pending_email,verified_at=now(),challenge_hash=null,pending_email=null,challenge_expires_at=null where customer_id=customer_uuid;
  return '{"verified":true}';
 elsif action<>'state' then raise exception 'Unknown action'; end if;
 return jsonb_build_object('enabled',test_passed,'email',profile.email,'verified',profile.verified_at is not null,'pendingEmail',profile.pending_email,'delivery',(select jsonb_build_object('status',d.status,'recipient',d.recipient,'kind',d.redemption_kind) from penny.email_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=customer_uuid));
end $$;
revoke all on function public.penny_email_api(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.penny_email_api(text,text,text,jsonb) to anon;
