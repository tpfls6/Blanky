begin;
create extension if not exists pgtap with schema extensions;

select plan(9);

insert into auth.users (id, email) values ('a1000000-0000-0000-0000-0000000000a1', 'pages@example.test');
insert into public.user_pages (id, user_id, name, schema_version, blocks) values
  ('33333333-3333-3333-3333-333333333333', 'a1000000-0000-0000-0000-0000000000a1', 'Board', 2, '[{"id":"w","type":"widget"}]'::jsonb),
  ('44444444-4444-4444-4444-444444444444', 'a1000000-0000-0000-0000-0000000000a1', 'Plain', 1, '[]'::jsonb);

set local role authenticated;
set local request.jwt.claim.sub = 'a1000000-0000-0000-0000-0000000000a1';

-- An app without the header (every app before this release) is schema 1.
select throws_ok(
  $$ update public.user_pages set name = 'Renamed', blocks = '[]'::jsonb where id = '33333333-3333-3333-3333-333333333333' $$,
  'P0001', null, 'an older app cannot rewrite a newer page while keeping its version number'
);
select throws_ok(
  $$ insert into public.user_pages (id, user_id, name, schema_version, blocks)
     values ('33333333-3333-3333-3333-333333333333', auth.uid(), 'Board', 2, '[]'::jsonb)
     on conflict (id) do update set name = excluded.name, blocks = excluded.blocks $$,
  'P0001', null, 'an older app upsert is rejected too'
);
select throws_ok(
  $$ delete from public.user_pages where id = '33333333-3333-3333-3333-333333333333' $$,
  'P0001', null, 'an older app cannot delete a newer page'
);
select is((select blocks from public.user_pages where id = '33333333-3333-3333-3333-333333333333'),
  '[{"id":"w","type":"widget"}]'::jsonb, 'the newer content is kept');
select lives_ok(
  $$ update public.user_pages set name = 'Plain renamed' where id = '44444444-4444-4444-4444-444444444444' $$,
  'pages of the current schema still save without the header (existing apps keep working)'
);

-- An app that understands schema 2 may edit it, but nobody may lower the version.
set local request.headers = '{"x-blanky-page-schema":"2"}';
select lives_ok(
  $$ update public.user_pages set name = 'Renamed by v2' where id = '33333333-3333-3333-3333-333333333333' $$,
  'an app that understands the schema can edit'
);
select throws_ok(
  $$ update public.user_pages set schema_version = 1 where id = '33333333-3333-3333-3333-333333333333' $$,
  'P0001', null, 'the version never goes back down'
);
set local request.headers = '{"x-blanky-page-schema":"1"}';
select throws_ok(
  $$ update public.user_pages set name = 'x' where id = '33333333-3333-3333-3333-333333333333' $$,
  'P0001', null, 'a schema-1 app that says so is refused as well'
);
set local request.headers = '{"x-blanky-page-schema":"2"}';
select lives_ok(
  $$ delete from public.user_pages where id = '33333333-3333-3333-3333-333333333333' $$,
  'an app that understands the schema can delete'
);

select * from finish();
rollback;
