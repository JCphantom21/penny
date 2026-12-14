-- Additive portal fulfillment extension. No existing Penny records are replaced.
create table penny.portal_contacts (
 customer_id uuid primary key references penny.customers(id), name text not null check(length(name) between 1 and 100),
 email text not null check(length(email)<=254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'), email_confirmation text not null check(email=email_confirmation),
 consented_at timestamptz not null default now(), consent_version text not null default 'redeemed-zero-balance-v1'
);
create table penny.portal_orders (
 id uuid primary key default gen_random_uuid(), email_id uuid unique not null, private_url text not null,
 session_id text, status text not null default 'selected' check(status in('selected','inspecting','manual_review','ready','blocked')),
 card_count int not null default 0 check(card_count in(0,5)), created_at timestamptz not null default now()
);
create table penny.portal_cards (
 order_id uuid not null references penny.portal_orders(id), slot int not null check(slot between 1 and 5),
 fingerprint text unique not null, private_url text not null, display_label text not null, selector text not null, previously_sent boolean not null default false,
 primary key(order_id,slot)
);
create table penny.portal_deliveries (
 id uuid primary key default gen_random_uuid(), reservation_id uuid unique not null references penny.reservations(id),
 order_id uuid not null, slot int not null, foreign key(order_id,slot) references penny.portal_cards(order_id,slot), unique(order_id,slot),
 recipient_name text not null, recipient_email text not null check(length(recipient_email)<=254 and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'),
 consented_at timestamptz not null, session_id text,
 status text not null default 'preparing' check(status in('preparing','manual_review','awaiting_approval','submitting','submitted','uncertain','blocked')),
 prepared_date date, approval_hash text, approved_at timestamptz, submitted_at timestamptz, evidence_hash text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table penny.portal_contacts enable row level security;
alter table penny.portal_orders enable row level security;
alter table penny.portal_cards enable row level security;
alter table penny.portal_deliveries enable row level security;
revoke all on penny.portal_contacts,penny.portal_orders,penny.portal_cards,penny.portal_deliveries from public,anon,authenticated;
create function public.penny_portal_api(gateway text,token text,action text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare cid uuid; contact penny.portal_contacts; order_row penny.portal_orders; job penny.portal_deliveries; reservation_row penny.reservations; item jsonb;
begin
 if not exists(select 1 from penny.config where gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex')) then raise exception 'Unauthorized'; end if;
 perform pg_advisory_xact_lock(7283901);
 if action='admin' then
  return jsonb_build_object('orders',coalesce((select jsonb_agg(jsonb_build_object('id',id,'emailId',email_id,'status',status,'cardCount',card_count)) from penny.portal_orders),'[]'::jsonb),
   'deliveries',coalesce((select jsonb_agg(to_jsonb(d)-'session_id'-'approval_hash'-'evidence_hash') from penny.portal_deliveries d),'[]'::jsonb),
   'contacts',coalesce((select jsonb_agg(jsonb_build_object('reservationId',r.id,'name',c.name,'email',c.email,'consentedAt',c.consented_at)) from penny.reservations r join penny.portal_contacts c on c.customer_id=r.customer_id),'[]'::jsonb));
 elsif action='select_order' then
  insert into penny.portal_orders(email_id,private_url) values((payload->>'emailId')::uuid,payload->>'url') on conflict(email_id) do nothing;
  select * into order_row from penny.portal_orders where email_id=(payload->>'emailId')::uuid;
  return to_jsonb(order_row);
 elsif action='order' then
  select * into order_row from penny.portal_orders where id=(payload->>'id')::uuid;
  if order_row.id is null then raise exception 'Order not found'; end if;return to_jsonb(order_row);
 elsif action='order_claim' then
  update penny.portal_orders set status='inspecting' where id=(payload->>'id')::uuid and status in('selected','manual_review','ready') returning * into order_row;
  if order_row.id is null then raise exception 'This order is already being inspected'; end if;return to_jsonb(order_row);
 elsif action='order_status' then
  update penny.portal_orders set status=payload->>'status',session_id=coalesce(payload->>'sessionId',session_id) where id=(payload->>'id')::uuid returning * into order_row;return jsonb_build_object('status',order_row.status);
 elsif action='cards' then
  select * into order_row from penny.portal_orders where id=(payload->>'id')::uuid;
  if order_row.card_count=5 then update penny.portal_orders set status='ready' where id=order_row.id; return '{"ok":true}'; end if;
  if jsonb_array_length(payload->'cards')<>5 then raise exception 'Exactly five individual cards required'; end if;
  for item in select * from jsonb_array_elements(payload->'cards') loop
   insert into penny.portal_cards(order_id,slot,fingerprint,private_url,display_label,selector,previously_sent) values(order_row.id,(item->>'slot')::int,item->>'fingerprint',item->>'url',item->>'label',item->>'selector',coalesce((item->>'previouslySent')::boolean,false));
   if coalesce((item->>'previouslySent')::boolean,false) then update penny.cards set enabled=false where id=(item->>'slot')::int and not exists(select 1 from penny.reservations where card_id=(item->>'slot')::int); end if;
  end loop;
  update penny.portal_orders set card_count=5,status='ready' where id=order_row.id;return '{"ok":true}';
 elsif action='prepare' then
  select * into reservation_row from penny.reservations where id=(payload->>'reservationId')::uuid and status='paid';
  if reservation_row.id is null then raise exception 'A paid, unfulfilled reservation is required'; end if;
  select * into contact from penny.portal_contacts where customer_id=reservation_row.customer_id;
  if contact.customer_id is null then raise exception 'The customer must save their name, matching email and consent first'; end if;
  if exists(select 1 from penny.email_deliveries where reservation_id=reservation_row.id) then raise exception 'Another delivery already exists for this reservation'; end if;
  select * into order_row from penny.portal_orders where id=(payload->>'orderId')::uuid and status='ready' and card_count=5;
  if order_row.id is null then raise exception 'Inspect and verify the five cards first'; end if;
  if exists(select 1 from penny.portal_deliveries where reservation_id=reservation_row.id) then raise exception 'This reservation already has a delivery; inspect its status instead'; end if;
  if exists(select 1 from penny.portal_cards where order_id=order_row.id and slot=reservation_row.card_id and previously_sent) then raise exception 'This card has a previous portal delivery and requires manual review'; end if;
  insert into penny.portal_deliveries(reservation_id,order_id,slot,recipient_name,recipient_email,consented_at,session_id) values(reservation_row.id,order_row.id,reservation_row.card_id,contact.name,contact.email,contact.consented_at,order_row.session_id) returning * into job;
  update penny.portal_orders set session_id=null where id=job.order_id;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='job' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid; if job.id is null then raise exception 'Delivery not found'; end if;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='card_identity' then
  return (select jsonb_build_object('fingerprint',fingerprint) from penny.portal_cards where order_id=(payload->>'orderId')::uuid and slot=(payload->>'slot')::int);
 elsif action='job_resume' then
  update penny.portal_deliveries set status='preparing',updated_at=now() where id=(payload->>'id')::uuid and status='manual_review' returning * into job;
  if job.id is null then raise exception 'Only a paused verification can be resumed'; end if;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='job_session' then
  update penny.portal_deliveries set session_id=payload->>'sessionId',updated_at=now() where id=(payload->>'id')::uuid and status='preparing'; return '{"ok":true}';
 elsif action='job_status' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid;
  if job.status not in ('preparing','manual_review') or payload->>'status' not in('manual_review','awaiting_approval','blocked','uncertain') then raise exception 'Invalid preparation transition'; end if;
  update penny.portal_deliveries set status=payload->>'status',session_id=coalesce(payload->>'sessionId',session_id),prepared_date=(payload->>'date')::date,approval_hash=payload->>'approvalHash',updated_at=now() where id=job.id;
  return '{"ok":true}';
 elsif action='approve' then
  update penny.portal_deliveries set status='submitting',approved_at=now(),updated_at=now()
   where id=(payload->>'id')::uuid and status='awaiting_approval' and prepared_date=(now() at time zone 'America/Los_Angeles')::date and approval_hash=payload->>'approvalHash' returning * into job;
  if job.id is null then raise exception 'Delivery is not ready, was already approved, or needs preparation for today'; end if;return to_jsonb(job);
 elsif action='submission_result' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid and status='submitting';
  if job.id is null then raise exception 'No approved submission in progress'; end if;
  if payload->>'status'='submitted' and length(payload->>'evidenceHash')=64 then
   update penny.portal_deliveries set status='submitted',submitted_at=now(),evidence_hash=payload->>'evidenceHash',updated_at=now() where id=job.id;
   update penny.reservations set status='fulfilled' where id=job.reservation_id;
  else update penny.portal_deliveries set status='uncertain',updated_at=now() where id=job.id; end if;
  return '{"ok":true}';
 end if;
 select id into cid from penny.customers where token_hash=encode(extensions.digest(token,'sha256'),'hex') and expires_at>now();
 if cid is null then raise exception 'Session expired'; end if;
 if action='save_contact' then
  if not exists(select 1 from penny.reservations where customer_id=cid and status='paid') then raise exception 'Complete simulated checkout before saving delivery details'; end if;
  if exists(select 1 from penny.portal_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=cid) then raise exception 'Delivery details are locked after preparation starts'; end if;
  if (payload->>'consent') is distinct from 'true' or (payload->>'email') is distinct from (payload->>'emailConfirmation') then raise exception 'Confirmed email and consent required'; end if;
  insert into penny.portal_contacts(customer_id,name,email,email_confirmation) values(cid,payload->>'name',payload->>'email',payload->>'emailConfirmation')
  on conflict(customer_id) do update set name=excluded.name,email=excluded.email,email_confirmation=excluded.email_confirmation,consented_at=now();
 elsif action<>'contact' then raise exception 'Unknown action'; end if;
 return jsonb_build_object('contact',(select to_jsonb(c)-'customer_id'-'email_confirmation' from penny.portal_contacts c where customer_id=cid),'locked',exists(select 1 from penny.portal_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=cid));
end $$;
revoke all on function public.penny_portal_api(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.penny_portal_api(text,text,text,jsonb) to anon;
