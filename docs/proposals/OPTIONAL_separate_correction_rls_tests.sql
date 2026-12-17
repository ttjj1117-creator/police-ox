-- OPTIONAL separate-channel proposal only. The default existing-root channel does not need it.
-- NOT run by this task. Run only on an isolated DB after the optional policy, never production.
-- Synthetic users and objects below roll back. Never use actual learner records.
begin;
create function pg_temp.correction_assert(ok boolean, description text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Correction RLS: %',description; end if; end;
$$;
insert into police_ox_access.allowed_emails(email) values ('correction-test@example.invalid');
insert into auth.users(id,email,email_confirmed_at) values
 ('e4520000-0000-4000-8000-000000000001','correction-test@example.invalid',now()),
 ('e4520000-0000-4000-8000-000000000002','correction-denied@example.invalid',now());
insert into storage.objects(bucket_id,name) values
 ('police-ox-shared','corrections/current.json'),
 ('police-ox-shared','corrections/releases/'||repeat('c',64)||'/plan.json.gz'),
 ('police-ox-shared','corrections/releases/'||repeat('c',64)||'/questions.json.gz'),
 ('police-ox-shared','corrections/releases/'||repeat('c',64)||'/explanations.json.gz'),
 ('police-ox-shared','corrections/releases/'||repeat('c',64)||'/private-backup.json.gz'),
 ('police-ox-shared','corrections/releases/'||repeat('Z',64)||'/questions.json.gz');
create policy correction_test_broad on storage.objects for all to anon,authenticated
 using(bucket_id='police-ox-shared') with check(bucket_id='police-ox-shared');
select set_config('storage.operation','storage.object.get_authenticated',true);
set local role anon;
select pg_temp.correction_assert((select count(*)=0 from storage.objects where bucket_id='police-ox-shared' and name like 'corrections/%'),'anonymous read denied');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','e4520000-0000-4000-8000-000000000001',true);
select pg_temp.correction_assert((select count(*)=4 from storage.objects where bucket_id='police-ox-shared' and name like 'corrections/%'),'only exact four GET paths are allowed');
select set_config('storage.operation','storage.object.list',true);
select pg_temp.correction_assert((select count(*)=0 from storage.objects where bucket_id='police-ox-shared' and name like 'corrections/%'),'listing denied');
select set_config('storage.operation','storage.object.get_authenticated',true);
select set_config('request.jwt.claim.sub','e4520000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"email":"correction-test@example.invalid"}',true);
select pg_temp.correction_assert((select count(*)=0 from storage.objects where bucket_id='police-ox-shared' and name like 'corrections/%'),'unapproved user and spoofed email denied');
reset role;
rollback;
