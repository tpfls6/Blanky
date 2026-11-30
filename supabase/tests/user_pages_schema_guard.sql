begin;
create extension if not exists pgtap with schema extensions;

select plan(5);

insert into auth.users (id, email) values ('a1000000-0000-0000-0000-0000000000a1', 'pages@example.test');

set local role authenticated;
set local request.jwt.claim.sub = 'a1000000-0000-0000-0000-0000000000a1';

insert into public.user_pages (id, user_id, name, schema_version, blocks)
values ('33333333-3333-3333-3333-333333333333', auth.uid(), 'Board', 2, '[{"id":"w","type":"widget"}]'::jsonb);

select throws_ok(
  $$ update public.user_pages set schema_version = 1, blocks = '[]'::jsonb where id = '33333333-3333-3333-3333-333333333333' $$,
  'P0001', null, 'an older app cannot lower the schema version'
);

select throws_ok(
  $$ insert into public.user_pages (id, user_id, name, schema_version, blocks)
     values ('33333333-3333-3333-3333-333333333333', auth.uid(), 'Board', 1, '[]'::jsonb)
     on conflict (id) do update set schema_version = excluded.schema_version, blocks = excluded.blocks $$,
  'P0001', null, 'an older app upsert is rejected too'
);

select is((select blocks from public.user_pages where id = '33333333-3333-3333-3333-333333333333'),
  '[{"id":"w","type":"widget"}]'::jsonb, 'the newer content is kept');

select lives_ok(
  $$ update public.user_pages set name = 'Renamed' where id = '33333333-3333-3333-3333-333333333333' $$,
  'same-version saves still work'
);

select lives_ok(
  $$ update public.user_pages set schema_version = 3 where id = '33333333-3333-3333-3333-333333333333' $$,
  'raising the version works'
);

select * from finish();
rollback;
