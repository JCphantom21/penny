-- Allow customer-supplied addresses; preserve confirmation, consent and approval guards.
alter table penny.portal_contacts drop constraint portal_contacts_email_check;
alter table penny.portal_contacts add constraint portal_contacts_email_check
 check(length(email)<=254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$');
alter table penny.portal_deliveries drop constraint portal_deliveries_recipient_email_check;
alter table penny.portal_deliveries add constraint portal_deliveries_recipient_email_check
 check(length(recipient_email)<=254 and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$');

do $migration$
declare definition text;
 restriction text := $old$ or (payload->>'email') is distinct from 'demo-recipient@example.com'$old$;
begin
 select pg_get_functiondef('public.penny_portal_api(text,text,text,jsonb)'::regprocedure) into definition;
 if strpos(definition,restriction)=0 then raise exception 'Expected recipient restriction not found; review function before migration'; end if;
 definition := replace(definition,restriction,'');
 definition := replace(definition,'Confirmed test email and consent required','Confirmed email and consent required');
 execute definition;
end $migration$;

