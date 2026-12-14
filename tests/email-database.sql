-- Transactional integration test. All changes, including the temporary gateway, roll back.
begin;
update penny.config set gateway_hash=encode(extensions.digest('penny-email-transaction-test','sha256'),'hex');
do $$
declare g text:='penny-email-transaction-test'; t text:=repeat('e',64); t2 text:=repeat('f',64); a jsonb; b jsonb; c uuid; rid uuid; jid uuid; free_card int; caught boolean;
begin
 select id into free_card from penny.cards where enabled and not exists(select 1 from penny.reservations r where r.card_id=cards.id) limit 1;
 if free_card is null then raise exception 'Test needs one free demo card; no customer data was changed'; end if;
 a:=public.penny_api(g,t,'session');
 select id into c from penny.customers where token_hash=encode(extensions.digest(t,'sha256'),'hex');
 a:=public.penny_api(g,t2,'session');
 insert into penny.reservations(customer_id,card_id,status) values(c,free_card,'paid') returning id into rid;
 caught:=false;begin perform public.penny_email_api('wrong',t,'state');exception when others then caught:=true;end; assert caught,'Gateway bypass';
 -- The real test gate starts closed. This transaction's test record is never committed.
 a:=public.penny_email_api(g,'','test_claim','{"email":"owner@example.test","sender":"penny@example.test"}');jid:=(a->'job'->>'id')::uuid;
 assert (a->>'send')::boolean;
 b:=public.penny_email_api(g,'','test_claim','{"email":"owner@example.test","sender":"penny@example.test"}');assert not (b->>'send')::boolean;
 a:=public.penny_email_api(g,'','result',jsonb_build_object('id',jid,'status','delivered','providerId','test-only','providerStatus','delivered'));
 caught:=false;begin perform public.penny_email_api(g,'','claim',jsonb_build_object('reservationId',rid,'sender','penny@example.test','kind','code','redemption','DEMO-EMAIL-TEST'));exception when others then caught:=true;end;assert caught,'Unverified email could be fulfilled';
 a:=public.penny_email_api(g,t,'request_verification',jsonb_build_object('email','customer@example.test','challengeHash',encode(extensions.digest(t||'customer@example.test'||'123456','sha256'),'hex')));
 a:=public.penny_email_api(g,t,'verify','{}');assert not (a->>'verified')::boolean,'Null-code bypass';
 for i in 1..4 loop a:=public.penny_email_api(g,t,'verify','{"code":"000000"}');assert not (a->>'verified')::boolean;end loop;
 a:=public.penny_email_api(g,t,'verify','{"code":"123456"}');assert not (a->>'verified')::boolean,'Attempt cap bypass';
 update penny.email_profiles set attempts=0,challenge_expires_at=now()-interval '1 second' where customer_id=c;
 a:=public.penny_email_api(g,t,'verify','{"code":"123456"}');assert not (a->>'verified')::boolean,'Expired code accepted';
 update penny.email_profiles set challenge_expires_at=now()+interval '10 minutes' where customer_id=c;
 a:=public.penny_email_api(g,t,'verify','{"code":"123456"}');assert (a->>'verified')::boolean;
 a:=public.penny_email_api(g,t,'verify','{"code":"123456"}');assert not (a->>'verified')::boolean,'OTP reuse';
 a:=public.penny_email_api(g,t2,'state');assert a->>'email' is null,'Other customer email leak';
 a:=public.penny_email_api(g,'','claim',jsonb_build_object('reservationId',rid,'sender','penny@example.test','kind','code','redemption','DEMO-EMAIL-TEST'));assert (a->>'send')::boolean;jid:=(a->'job'->>'id')::uuid;
 b:=public.penny_email_api(g,'','claim',jsonb_build_object('reservationId',rid,'sender','penny@example.test','kind','code','redemption','DIFFERENT'));assert not (b->>'send')::boolean;assert b->'job'->>'redemption'='DEMO-EMAIL-TEST','Assignment changed after claim';
 caught:=false;begin perform public.penny_email_api(g,t,'request_verification','{"email":"attacker@example.test","challengeHash":"fake"}');exception when others then caught:=true;end;assert caught,'Recipient changed after send';
 a:=public.penny_email_api(g,'','result',jsonb_build_object('id',jid,'status','pending','providerId','test-only-fulfillment','providerStatus','queued'));
 assert (select status from penny.reservations where id=rid)='paid','Pending reported as fulfilled';
 a:=public.penny_email_api(g,'','result',jsonb_build_object('id',jid,'status','delivered','providerStatus','delivered'));
 assert (select status from penny.reservations where id=rid)='fulfilled';
 a:=public.penny_api(g,t,'state');assert a->>'giftCard'='DEMO-EMAIL-TEST';
 a:=public.penny_api(g,t2,'state');assert a->>'giftCard' is null,'Other customer gift card leak';
 a:=public.penny_email_api(g,'','result',jsonb_build_object('id',jid,'status','pending','providerStatus','queued'));assert a->>'status'='delivered','Stale lookup regressed delivery';
end $$;
rollback;
select 'passed: verification, ownership, idempotency, fulfillment; all fixtures rolled back' as result;
