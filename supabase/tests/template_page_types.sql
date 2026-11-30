begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, email, raw_user_meta_data) values
  ('e1000000-0000-0000-0000-000000000001', 'diary-author@example.test', '{"name":"Author"}'),
  ('e1000000-0000-0000-0000-000000000002', 'diary-user@example.test', '{}');
insert into public.app_admins (user_id) values ('e1000000-0000-0000-0000-000000000001');
insert into public.user_pages (id, user_id, name, kind, blocks, collections, template, field_labels) values
  ('e2000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', '감사 일기', 'page', '[]', '[]', 'diary', '{"body":"오늘 감사한 일"}');
insert into public.custom_record_types (id, user_id, name, color, description, schema) values
  ('e2000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', '감사 일기', '#3A62B0', 'blanky:page:diary:v1', '{"blocks":[]}');
insert into public.custom_records (id, user_id, record_type_id, title, values) values
  ('e3000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000001', 'e2000000-0000-0000-0000-000000000001', 'private entry', '{"body":"secret"}');

set local role authenticated;
set local request.jwt.claim.sub = 'e1000000-0000-0000-0000-000000000001';
select lives_ok($$select public.publish_template('e2000000-0000-0000-0000-000000000001', '감사 일기', '설명', 'free', '{}', '', '{}', 'ko', '', '{e3000000-0000-0000-0000-000000000001}')$$, 'a diary page can be published');
select is((select v.snapshot->>'pageType' from public.template_versions v join public.template_listings l on l.id = v.listing_id where l.name = '감사 일기'), 'diary', 'the snapshot keeps the page type');
select is((select v.snapshot->'fieldLabels' from public.template_versions v join public.template_listings l on l.id = v.listing_id where l.name = '감사 일기'), '{"body":"오늘 감사한 일"}'::jsonb, 'the snapshot keeps the field names');
select is((select v.snapshot->'samples' from public.template_versions v join public.template_listings l on l.id = v.listing_id where l.name = '감사 일기'), '[]'::jsonb, 'personal diary entries are never published');
select lives_ok($$select public.review_template((select id from public.template_listings where name = '감사 일기'), 'published')$$, 'admin publishes');

set local request.jwt.claim.sub = 'e1000000-0000-0000-0000-000000000002';
select lives_ok($$select public.install_template((select id from public.template_listings where name = '감사 일기'), 'e4000000-0000-0000-0000-000000000001',
  '{"page":{"id":"e5000000-0000-0000-0000-000000000001","name":"감사 일기","icon":"BookOpen","blocks":[],"template":"diary","fieldLabels":{"body":"오늘 감사한 일"}},"collections":[],"records":[]}'::jsonb)$$, 'installing it works');
select is((select template from public.user_pages where id = 'e5000000-0000-0000-0000-000000000001'), 'diary', 'the installed page is a diary page');
select is((select field_labels from public.user_pages where id = 'e5000000-0000-0000-0000-000000000001'), '{"body":"오늘 감사한 일"}'::jsonb, 'with the field names');
select lives_ok($$insert into public.custom_records (user_id, record_type_id, title, values) values (auth.uid(), 'e5000000-0000-0000-0000-000000000001', 'first', '{}')$$, 'entries can be saved to the installed page');
select is((select template from public.user_pages where id = (select (public.install_template((select id from public.template_listings where name = '감사 일기'), 'e4000000-0000-0000-0000-000000000002',
  '{"page":{"id":"e5000000-0000-0000-0000-000000000002","name":"x","blocks":[],"template":"evil"},"collections":[],"records":[]}'::jsonb)->>'pageId')::uuid)), null, 'an unknown page type is ignored, not stored');

select * from finish();
rollback;
