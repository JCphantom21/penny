-- Automatic rounds for the same five explicitly reusable, redeemed $0 demo cards.
-- No customer, chat, reservation or delivery records are deleted.
create table penny.demo_rounds (
 id integer primary key, started_at timestamptz not null default now(), completed_at timestamptz
);
create unique index demo_rounds_one_active on penny.demo_rounds ((true)) where completed_at is null;
alter table penny.demo_rounds enable row level security;
revoke all on penny.demo_rounds from public,anon,authenticated;
insert into penny.demo_rounds(id,started_at) values(1,'1970-01-01');
create function penny.active_round() returns integer language sql stable set search_path='' as
 $$select id from penny.demo_rounds where completed_at is null$$;
revoke all on function penny.active_round() from public,anon,authenticated;
alter table penny.reservations add column round_id integer not null default 1 references penny.demo_rounds(id);
alter table penny.messages add column round_id integer not null default 1 references penny.demo_rounds(id);
alter table penny.portal_contacts add column round_id integer not null default 1 references penny.demo_rounds(id);
alter table penny.portal_deliveries add column round_id integer not null default 1 references penny.demo_rounds(id);
alter table penny.reservations alter column round_id set default penny.active_round();
alter table penny.messages alter column round_id set default penny.active_round();
alter table penny.portal_contacts alter column round_id set default penny.active_round();
alter table penny.portal_deliveries alter column round_id set default penny.active_round();
alter table penny.reservations drop constraint reservations_customer_id_key, drop constraint reservations_card_id_key;
alter table penny.reservations add unique(customer_id,round_id), add unique(card_id,round_id);
alter table penny.portal_contacts drop constraint portal_contacts_pkey;
alter table penny.portal_contacts add primary key(customer_id,round_id);
alter table penny.portal_deliveries drop constraint portal_deliveries_order_id_slot_key;
alter table penny.portal_deliveries add unique(order_id,slot,round_id);
alter table penny.portal_deliveries add column demo_reuse boolean not null default true,
 add column previous_confirmation_hash text check(previous_confirmation_hash is null or length(previous_confirmation_hash)=64);
create index reservations_round on penny.reservations(round_id);
create index messages_customer_round on penny.messages(customer_id,round_id,id);
create index portal_deliveries_round on penny.portal_deliveries(round_id);
-- Re-enable only unassigned cards previously disabled because this order was emailed before.
update penny.cards set enabled=true where exists(select 1 from penny.portal_cards p where p.slot=cards.id and p.previously_sent)
 and not exists(select 1 from penny.reservations r where r.card_id=cards.id and r.round_id=penny.active_round());
create function penny.advance_demo_round() returns integer language plpgsql set search_path='' as $$
declare round_number integer;
begin
 perform pg_advisory_xact_lock(7283901);
 round_number:=penny.active_round();
 if (select count(distinct r.card_id) from penny.reservations r join penny.portal_deliveries d on d.reservation_id=r.id and d.round_id=r.round_id
     where r.round_id=round_number and r.status='fulfilled' and d.status='submitted' and d.approved_at is not null and d.submitted_at is not null and length(d.evidence_hash)=64)=5 then
  update penny.demo_rounds set completed_at=now() where id=round_number;
  insert into penny.demo_rounds(id) values(round_number+1);
  update penny.cards set enabled=true;
  update penny.portal_orders set session_id=null;
  return round_number+1;
 end if;
 return round_number;
end $$;
revoke all on function penny.advance_demo_round() from public,anon,authenticated;

create or replace function public.penny_api(gateway text, token text, action text, payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare c penny.customers; reservation_record penny.reservations; card int; result jsonb; k text; n int; ref uuid;
begin
 if not exists(select 1 from penny.config where gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex')) then raise exception 'Unauthorized'; end if;
 -- Serialize capacity, referral rewards, and checkout; five-card demo keeps transactions small.
 perform pg_advisory_xact_lock(7283901);
 delete from penny.reservations where round_id=penny.active_round() and status='reserved' and expires_at<now();
 if action='limit' then
  k:=payload->>'key';
  insert into penny.limits(key,hits,bucket) values(k,1,date_trunc('hour',now())) on conflict(key) do update set hits=case when penny.limits.bucket=date_trunc('hour',now()) then penny.limits.hits+1 else 1 end,bucket=date_trunc('hour',now()) returning hits into n;
  return jsonb_build_object('allowed',n<=(payload->>'max')::int);
 end if;
 if action='admin' then
  return jsonb_build_object('roundId',penny.active_round(),'reservations',coalesce((select jsonb_agg(to_jsonb(x)) from (select r.*,customer_alias.referral_code from penny.reservations r join penny.customers customer_alias on customer_alias.id=r.customer_id where r.round_id=penny.active_round() order by created_at desc) x),'[]'::jsonb),'cards',(select jsonb_agg(jsonb_build_object('id',id,'enabled',enabled,'assigned',exists(select 1 from penny.reservations r where r.card_id=cards.id and r.round_id=penny.active_round()))) from penny.cards));
 elsif action='fulfill' then
  if exists(select 1 from penny.portal_deliveries where reservation_id=(payload->>'id')::uuid) then raise exception 'A portal delivery already exists for this reservation'; end if;
  update penny.reservations set status='fulfilled' where id=(payload->>'id')::uuid and round_id=penny.active_round() and status='paid';
  if not found then raise exception 'Only paid reservations can be fulfilled'; end if;
  return '{"ok":true}';
 elsif action='inventory' then
  if exists(select 1 from penny.reservations where card_id=(payload->>'id')::int and round_id=penny.active_round()) then raise exception 'An assigned card cannot be changed'; end if;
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
  select * into reservation_record from penny.reservations where customer_id=c.id and round_id=penny.active_round();
  if reservation_record.id is null then
   select id into card from penny.cards where enabled and not exists(select 1 from penny.reservations where card_id=cards.id and round_id=penny.active_round()) order by id limit 1;
   if card is null then raise exception 'This group is full. No cards remain.'; end if;
   insert into penny.reservations(customer_id,card_id,status,price_cents) values(c.id,card,'reserved',case when c.reward_earned then 1740 else 1840 end);
  end if;
 elsif action='cancel' then
  delete from penny.reservations where customer_id=c.id and round_id=penny.active_round() and status='reserved';
 elsif action='checkout' then
  update penny.reservations set status='paid',expires_at=null,price_cents=case when c.reward_earned then 1740 else 1840 end where customer_id=c.id and round_id=penny.active_round() and status='reserved' returning * into reservation_record;
  if reservation_record.id is null and not exists(select 1 from penny.reservations where customer_id=c.id and round_id=penny.active_round() and status in('paid','fulfilled')) then raise exception 'Reserve a card before checkout'; end if;
  if reservation_record.id is not null and c.referred_by is not null then
   update penny.customers set reward_earned=true where id=c.referred_by and not reward_earned;
   if found then
    update penny.reservations set price_cents=case when status='reserved' then 1740 else price_cents end,refund_cents=case when status in('paid','fulfilled') and price_cents=1840 then 100 else 0 end where customer_id=c.referred_by and round_id=penny.active_round();
   end if;
  end if;
 elsif action not in ('session','state') then raise exception 'Unknown action';
 end if;
 select jsonb_build_object('remaining',(select count(*) from penny.cards where enabled and not exists(select 1 from penny.reservations where card_id=cards.id and round_id=penny.active_round())), 'capacity',5,'roundId',penny.active_round(),'priceCents',case when c.reward_earned then 1740 else 1840 end,'rewardEarned',c.reward_earned,'referralCode',c.referral_code,'memory',c.memory,'reservation',(select to_jsonb(r) - 'customer_id' from penny.reservations r where customer_id=c.id and round_id=penny.active_round()),'giftCard',(select cards.code from penny.cards cards join penny.reservations r on r.card_id=cards.id where r.customer_id=c.id and r.round_id=penny.active_round() and r.status='fulfilled'),'messages',coalesce((select jsonb_agg(to_jsonb(m) order by id) from (select id,role,content from penny.messages where customer_id=c.id and round_id=penny.active_round() order by id desc limit 20)m),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.penny_api(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.penny_api(text,text,text,jsonb) to anon;

create or replace function public.penny_portal_api(gateway text,token text,action text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare cid uuid; contact penny.portal_contacts; order_row penny.portal_orders; job penny.portal_deliveries; reservation_row penny.reservations; item jsonb;
begin
 if not exists(select 1 from penny.config where gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex')) then raise exception 'Unauthorized'; end if;
 perform pg_advisory_xact_lock(7283901);
 if action='admin' then
  return jsonb_build_object('roundId',penny.active_round(),'completedCount',(select count(*) from penny.portal_deliveries where round_id=penny.active_round() and status='submitted'),'history',coalesce((select jsonb_agg(jsonb_build_object('round',round_id,'slot',slot,'name',recipient_name,'email',recipient_email,'status',status,'submittedAt',submitted_at) order by round_id desc,slot) from penny.portal_deliveries where round_id<>penny.active_round()),'[]'::jsonb),'orders',coalesce((select jsonb_agg(jsonb_build_object('id',id,'emailId',email_id,'status',status,'cardCount',card_count)) from penny.portal_orders),'[]'::jsonb),
   'deliveries',coalesce((select jsonb_agg(to_jsonb(d)-'session_id'-'approval_hash'-'evidence_hash'-'previous_confirmation_hash') from penny.portal_deliveries d where d.round_id=penny.active_round()),'[]'::jsonb),
   'contacts',coalesce((select jsonb_agg(jsonb_build_object('reservationId',r.id,'name',c.name,'email',c.email,'consentedAt',c.consented_at)) from penny.reservations r join penny.portal_contacts c on c.customer_id=r.customer_id and c.round_id=r.round_id where r.round_id=penny.active_round()),'[]'::jsonb));
 elsif action='select_order' then
  insert into penny.portal_orders(email_id,private_url) values((payload->>'emailId')::uuid,payload->>'url') on conflict(email_id) do nothing;
  select * into order_row from penny.portal_orders where email_id=(payload->>'emailId')::uuid;
  return to_jsonb(order_row);
 elsif action='order' then
  select * into order_row from penny.portal_orders where id=(payload->>'id')::uuid;
  if order_row.id is null then raise exception 'Order not found'; end if;return to_jsonb(order_row);
 elsif action='order_claim' then
  update penny.portal_orders set session_id=case when status='blocked' then null else session_id end,status='inspecting' where id=(payload->>'id')::uuid and status in('selected','manual_review','ready','blocked') returning * into order_row;
  if order_row.id is null then raise exception 'This order is already being inspected'; end if;return to_jsonb(order_row);
 elsif action='order_status' then
  update penny.portal_orders set status=payload->>'status',session_id=coalesce(payload->>'sessionId',session_id) where id=(payload->>'id')::uuid returning * into order_row;return jsonb_build_object('status',order_row.status);
 elsif action='cards' then
  select * into order_row from penny.portal_orders where id=(payload->>'id')::uuid;
  if order_row.card_count=5 then update penny.portal_orders set status='ready' where id=order_row.id; return '{"ok":true}'; end if;
  if jsonb_array_length(payload->'cards')<>5 then raise exception 'Exactly five individual cards required'; end if;
  for item in select * from jsonb_array_elements(payload->'cards') loop
   insert into penny.portal_cards(order_id,slot,fingerprint,private_url,display_label,selector,previously_sent) values(order_row.id,(item->>'slot')::int,item->>'fingerprint',item->>'url',item->>'label',item->>'selector',coalesce((item->>'previouslySent')::boolean,false));
  end loop;
  update penny.portal_orders set card_count=5,status='ready' where id=order_row.id;return '{"ok":true}';
 elsif action='prepare' then
  select * into reservation_row from penny.reservations where id=(payload->>'reservationId')::uuid and round_id=penny.active_round() and status='paid';
  if reservation_row.id is null then raise exception 'A paid, unfulfilled reservation is required'; end if;
  select * into contact from penny.portal_contacts where customer_id=reservation_row.customer_id and round_id=reservation_row.round_id;
  if contact.customer_id is null then raise exception 'The customer must save their name, matching email and consent first'; end if;
  if exists(select 1 from penny.email_deliveries where reservation_id=reservation_row.id) then raise exception 'Another delivery already exists for this reservation'; end if;
  select * into order_row from penny.portal_orders where id=(payload->>'orderId')::uuid and status='ready' and card_count=5;
  if order_row.id is null then raise exception 'Inspect and verify the five cards first'; end if;
  if exists(select 1 from penny.portal_deliveries where reservation_id=reservation_row.id) then raise exception 'This reservation already has a delivery; inspect its status instead'; end if;
  insert into penny.portal_deliveries(reservation_id,order_id,slot,recipient_name,recipient_email,consented_at,session_id) values(reservation_row.id,order_row.id,reservation_row.card_id,contact.name,contact.email,contact.consented_at,order_row.session_id) returning * into job;
  update penny.portal_orders set session_id=null where id=job.order_id;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='job' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid; if job.id is null then raise exception 'Delivery not found'; end if;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='card_identity' then
  return (select jsonb_build_object('fingerprint',fingerprint) from penny.portal_cards where order_id=(payload->>'orderId')::uuid and slot=(payload->>'slot')::int);
 elsif action='job_restart' then
  update penny.portal_deliveries set status='preparing',session_id=null,prepared_date=null,approval_hash=null,previous_confirmation_hash=null,updated_at=now()
   where id=(payload->>'id')::uuid and round_id=penny.active_round() and approved_at is null and status in('manual_review','awaiting_approval','blocked') returning * into job;
  if job.id is null then raise exception 'Only an unsubmitted preparation can be restarted'; end if;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='job_resume' then
  update penny.portal_deliveries set status='preparing',updated_at=now() where id=(payload->>'id')::uuid and status='manual_review' returning * into job;
  if job.id is null then raise exception 'Only a paused verification can be resumed'; end if;
  return to_jsonb(job)||jsonb_build_object('private_url',(select private_url from penny.portal_cards where order_id=job.order_id and slot=job.slot),'selector',(select selector from penny.portal_cards where order_id=job.order_id and slot=job.slot));
 elsif action='job_session' then
  update penny.portal_deliveries set session_id=payload->>'sessionId',updated_at=now() where id=(payload->>'id')::uuid and status='preparing'; return '{"ok":true}';
 elsif action='job_status' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid;
  if job.status not in ('preparing','manual_review') or payload->>'status' not in('manual_review','awaiting_approval','blocked','uncertain') then raise exception 'Invalid preparation transition'; end if;
  update penny.portal_deliveries set status=payload->>'status',session_id=coalesce(payload->>'sessionId',session_id),prepared_date=(payload->>'date')::date,approval_hash=payload->>'approvalHash',previous_confirmation_hash=coalesce(payload->>'previousConfirmationHash',previous_confirmation_hash),updated_at=now() where id=job.id;
  return '{"ok":true}';
 elsif action='approve' then
  update penny.portal_deliveries set status='submitting',approved_at=now(),updated_at=now()
   where id=(payload->>'id')::uuid and round_id=penny.active_round() and previous_confirmation_hash is not null and status='awaiting_approval' and prepared_date=(now() at time zone 'America/Los_Angeles')::date and approval_hash=payload->>'approvalHash' returning * into job;
  if job.id is null then raise exception 'Delivery is not ready, was already approved, or needs preparation for today'; end if;return to_jsonb(job);
 elsif action='submission_result' then
  select * into job from penny.portal_deliveries where id=(payload->>'id')::uuid and status='submitting';
  if job.id is null then raise exception 'No approved submission in progress'; end if;
  if payload->>'status'='submitted' and length(payload->>'evidenceHash')=64 then
   update penny.portal_deliveries set status='submitted',submitted_at=now(),evidence_hash=payload->>'evidenceHash',updated_at=now() where id=job.id;
   update penny.reservations set status='fulfilled' where id=job.reservation_id;
   perform penny.advance_demo_round();
  else update penny.portal_deliveries set status='uncertain',updated_at=now() where id=job.id; end if;
  return '{"ok":true}';
 end if;
 select id into cid from penny.customers where token_hash=encode(extensions.digest(token,'sha256'),'hex') and expires_at>now();
 if cid is null then raise exception 'Session expired'; end if;
 if action='save_contact' then
  if not exists(select 1 from penny.reservations where customer_id=cid and round_id=penny.active_round() and status='paid') then raise exception 'Complete simulated checkout before saving delivery details'; end if;
  if exists(select 1 from penny.portal_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=cid and r.round_id=penny.active_round()) then raise exception 'Delivery details are locked after preparation starts'; end if;
  if (payload->>'consent') is distinct from 'true' or (payload->>'email') is distinct from (payload->>'emailConfirmation') then raise exception 'Confirmed email and consent required'; end if;
  insert into penny.portal_contacts(customer_id,name,email,email_confirmation) values(cid,payload->>'name',payload->>'email',payload->>'emailConfirmation')
  on conflict(customer_id,round_id) do update set name=excluded.name,email=excluded.email,email_confirmation=excluded.email_confirmation,consented_at=now();
 elsif action<>'contact' then raise exception 'Unknown action'; end if;
 return jsonb_build_object('contact',(select to_jsonb(c)-'customer_id'-'email_confirmation' from penny.portal_contacts c where customer_id=cid and round_id=penny.active_round()),'locked',exists(select 1 from penny.portal_deliveries d join penny.reservations r on r.id=d.reservation_id where r.customer_id=cid and r.round_id=penny.active_round()));
end $$;
revoke all on function public.penny_portal_api(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.penny_portal_api(text,text,text,jsonb) to anon;
