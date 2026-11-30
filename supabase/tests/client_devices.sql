begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, email) values
  ('f1000000-0000-0000-0000-000000000001', 'device-a@example.test'),
  ('f1000000-0000-0000-0000-000000000002', 'device-b@example.test');

set local role authenticated;
set local request.jwt.claim.sub = 'f1000000-0000-0000-0000-000000000001';
select lives_ok($$insert into public.client_devices (user_id, device_id, platform, app_version) values (auth.uid(), 'f2000000-0000-0000-0000-000000000001', 'pwa', '2026.11.30+abc1234')$$, 'a device reports its build');
select lives_ok($$insert into public.client_devices (user_id, device_id, platform, app_version, last_seen_at) values (auth.uid(), 'f2000000-0000-0000-0000-000000000001', 'pwa', '2026.12.01+def5678', now())
  on conflict (user_id, device_id) do update set app_version = excluded.app_version, platform = excluded.platform, last_seen_at = excluded.last_seen_at$$, 'a later report updates the same device');
select is((select app_version from public.client_devices where device_id = 'f2000000-0000-0000-0000-000000000001'), '2026.12.01+def5678', 'the newest build is kept');
select throws_ok($$insert into public.client_devices (user_id, device_id, platform, app_version) values ('f1000000-0000-0000-0000-000000000002', gen_random_uuid(), 'web', 'x')$$, null, null, 'nobody reports for another account');

set local request.jwt.claim.sub = 'f1000000-0000-0000-0000-000000000002';
select is_empty($$select 1 from public.client_devices$$, 'devices of other accounts are invisible');

reset role;
delete from auth.users where id = 'f1000000-0000-0000-0000-000000000001';
select is((select count(*) from public.client_devices)::int, 0, 'deleting the account removes its devices');

select * from finish();
rollback;
