-- Transactional regression test. All records and configuration changes roll back.
-- Exercises database state only: no browser sessions, provider sends or OpenAI calls.
begin;
select pg_advisory_xact_lock(7283901);
do $test$
declare
 gateway text:=encode(extensions.gen_random_bytes(32),'hex');
 token text; first_token text; round_number integer; order_id uuid;
 job_id uuid; first_job uuid; reservation_id uuid; s jsonb; job jsonb;
 card_data jsonb; i integer; rejected boolean; first_customer uuid;
begin
 update penny.config set gateway_hash=encode(extensions.digest(gateway,'sha256'),'hex');
 round_number:=penny.active_round()+1;
 update penny.demo_rounds set completed_at=now() where completed_at is null;
 insert into penny.demo_rounds(id) values(round_number);
 update penny.cards set enabled=true;
 s:=public.penny_portal_api(gateway,'','select_order',jsonb_build_object('emailId',gen_random_uuid(),'url','https://www.memberedelivery.com/test-only-do-not-open'));
 order_id:=(s->>'id')::uuid;
 select jsonb_agg(jsonb_build_object('slot',n,'fingerprint',encode(extensions.digest(order_id::text||n,'sha256'),'hex'),'url','https://www.memberedelivery.com/test-only-do-not-open','label','Subway $20 demo','selector','test-only','previouslySent',true)) into card_data from generate_series(1,5) n;
 perform public.penny_portal_api(gateway,'','cards',jsonb_build_object('id',order_id,'cards',card_data));
 for i in 1..5 loop
  token:=encode(extensions.gen_random_bytes(32),'hex');
  if i=1 then first_token:=token; end if;
  perform public.penny_api(gateway,token,'session');
  s:=public.penny_api(gateway,token,'reserve');
  if (s->'reservation'->>'card_id')::int<>i then raise exception 'Wrong card assignment'; end if;
  reservation_id:=(s->'reservation'->>'id')::uuid;
  perform public.penny_api(gateway,token,'checkout');
  perform public.penny_api(gateway,token,'message','{"role":"user","content":"Previous round recipient"}');
  perform public.penny_portal_api(gateway,token,'save_contact',jsonb_build_object('name','Demo person '||i,'email','person'||i||'@example.com','emailConfirmation','person'||i||'@example.com','consent',true));
  job:=public.penny_portal_api(gateway,'','prepare',jsonb_build_object('reservationId',reservation_id,'orderId',order_id));
  job_id:=(job->>'id')::uuid;
  if i=1 then first_job:=job_id; end if;
  if not (job->>'demo_reuse')::boolean then raise exception 'Reusable demo not enabled'; end if;
  rejected:=false;
  begin perform public.penny_portal_api(gateway,'','prepare',jsonb_build_object('reservationId',reservation_id,'orderId',order_id));
  exception when others then rejected:=true; end;
  if not rejected then raise exception 'Duplicate preparation accepted'; end if;
  perform public.penny_portal_api(gateway,'','job_status',jsonb_build_object('id',job_id,'status','awaiting_approval','sessionId','test-only','date',(now() at time zone 'America/Los_Angeles')::date,'approvalHash',repeat('a',64),'previousConfirmationHash',repeat('b',64)));
  if i=1 then
   perform public.penny_portal_api(gateway,'','job_restart',jsonb_build_object('id',job_id));
   perform public.penny_portal_api(gateway,'','job_status',jsonb_build_object('id',job_id,'status','awaiting_approval','sessionId','test-only','date',(now() at time zone 'America/Los_Angeles')::date,'approvalHash',repeat('a',64),'previousConfirmationHash',repeat('b',64)));
  end if;
  rejected:=false;
  begin perform public.penny_portal_api(gateway,'','submission_result',jsonb_build_object('id',job_id,'status','submitted','evidenceHash',repeat('e',64)));
  exception when others then rejected:=true; end;
  if not rejected then raise exception 'Submission without approval accepted'; end if;
  perform public.penny_portal_api(gateway,'','approve',jsonb_build_object('id',job_id,'approvalHash',repeat('a',64)));
  rejected:=false;
  begin perform public.penny_portal_api(gateway,'','approve',jsonb_build_object('id',job_id,'approvalHash',repeat('a',64)));
  exception when others then rejected:=true; end;
  if not rejected then raise exception 'Duplicate approval accepted'; end if;
  if i=5 then
   begin
    perform public.penny_portal_api(gateway,'','submission_result',jsonb_build_object('id',job_id,'status','uncertain'));
    if penny.active_round()<>round_number then raise exception 'Uncertain submission advanced round'; end if;
    rejected:=false;
    begin perform public.penny_portal_api(gateway,'','job_restart',jsonb_build_object('id',job_id));
    exception when others then rejected:=true; end;
    if not rejected then raise exception 'Uncertain submission could restart'; end if;
    raise sqlstate 'Z0001'; -- Restore the submitting state after testing uncertainty.
   exception when sqlstate 'Z0001' then null; end;
  end if;
  perform public.penny_portal_api(gateway,'','submission_result',jsonb_build_object('id',job_id,'status','submitted','evidenceHash',repeat('e',64)));
  if i<5 and penny.active_round()<>round_number then raise exception 'Round advanced before five confirmations'; end if;
 end loop;
 if penny.active_round()<>round_number+1 then raise exception 'Round did not advance after five confirmations'; end if;
 s:=public.penny_api(gateway,first_token,'state');
 if (s->>'remaining')::int<>5 or s->'reservation'<>'null'::jsonb or s->'messages'<>'[]'::jsonb then raise exception 'New round did not clear active state'; end if;
 s:=public.penny_portal_api(gateway,first_token,'contact');
 if s->'contact'<>'null'::jsonb or (s->>'locked')::boolean then raise exception 'Old recipient leaked into new round'; end if;
 rejected:=false;
 begin perform public.penny_portal_api(gateway,first_token,'save_contact','{"name":"New person","email":"new@example.com","emailConfirmation":"new@example.com","consent":true}');
 exception when others then rejected:=true; end;
 if not rejected then raise exception 'New contact accepted without new checkout'; end if;
 perform public.penny_api(gateway,first_token,'reserve');
 perform public.penny_api(gateway,first_token,'checkout');
 perform public.penny_portal_api(gateway,first_token,'save_contact','{"name":"New person","email":"new@example.com","emailConfirmation":"new@example.com","consent":true}');
 select id into first_customer from penny.customers where token_hash=encode(extensions.digest(first_token,'sha256'),'hex');
 if (select count(*) from penny.portal_contacts where customer_id=first_customer)<>2 then raise exception 'Previous recipient was overwritten'; end if;
 if (select count(*) from penny.portal_deliveries where round_id=round_number and status='submitted')<>5 then raise exception 'Delivery history was lost'; end if;
 s:=public.penny_portal_api(gateway,'','admin');
 if s::text like '%session_id%' or s::text like '%private_url%' or s::text like '%confirmation_hash%' then raise exception 'Admin response exposed private state'; end if;
 if jsonb_array_length(s->'history')<5 then raise exception 'Admin history missing'; end if;
end $test$;
rollback;
select 'PASS: five confirmations advance exactly one round; fresh contacts and five-card capacity; history retained; duplicate, premature and uncertain sends blocked; all test writes rolled back' as result;
