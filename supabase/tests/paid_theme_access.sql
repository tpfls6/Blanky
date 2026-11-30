begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values
  ('d1000000-0000-0000-0000-000000000001', 'creator@example.test'),
  ('d1000000-0000-0000-0000-000000000002', 'buyer@example.test');
insert into public.themes (id, creator_id, name, visibility, pricing_type, price, theme_config, custom_css)
values
  ('d2000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'Paid', 'public', 'paid', 3000, '{"mode":"light"}', '[data-theme-slot=app]{color:red}'),
  ('d2000000-0000-0000-0000-000000000002', 'd1000000-0000-0000-0000-000000000001', 'Free', 'public', 'free', 0, '{"mode":"light"}', '');

set local role authenticated;
set local request.jwt.claim.sub = 'd1000000-0000-0000-0000-000000000002';
select is_empty($$select custom_css from public.themes where id = 'd2000000-0000-0000-0000-000000000001'$$, 'a paid theme row (package, CSS) is hidden from users without it');
select isnt_empty($$select id from public.themes where id = 'd2000000-0000-0000-0000-000000000002'$$, 'free public themes stay readable');
select is((select price from public.store_paid_themes() where id = 'd2000000-0000-0000-0000-000000000001'), 3000, 'the store still lists the paid theme with its price');
select is((select count(*) from information_schema.routines r join information_schema.parameters p on p.specific_name = r.specific_name
  where r.routine_name = 'store_paid_themes' and p.parameter_mode = 'OUT' and p.parameter_name in ('custom_css', 'theme_package', 'manifest', 'package_url'))::int, 0, 'the listing carries no package fields');
select throws_ok($$insert into public.user_themes (user_id, theme_id, acquired_type) values (auth.uid(), 'd2000000-0000-0000-0000-000000000001', 'purchase')$$, null, null, 'a user cannot grant themselves a purchase');
select throws_ok($$select public.install_theme('d2000000-0000-0000-0000-000000000001')$$, null, null, 'installing a paid theme without purchase is refused');
select is(public.theme_object_allowed('theme-assets', 'd1000000-0000-0000-0000-000000000001/d2000000-0000-0000-0000-000000000001/v/assets/bg.png'), false, 'paid theme assets are blocked');
select is(public.theme_object_allowed('theme-packages', 'd1000000-0000-0000-0000-000000000001/d2000000-0000-0000-0000-000000000001/v/theme.blankytheme'), false, 'paid theme package file is blocked');
select is(public.theme_object_allowed('theme-previews', 'd1000000-0000-0000-0000-000000000001/d2000000-0000-0000-0000-000000000001/v/preview/1.png'), true, 'paid theme previews stay visible in the store');
select is(public.theme_object_allowed('theme-assets', 'd1000000-0000-0000-0000-000000000001/d2000000-0000-0000-0000-000000000002/v/assets/bg.png'), true, 'free theme assets stay readable');

-- A purchase (granted by the server) unlocks the theme.
reset role;
insert into public.user_themes (user_id, theme_id, acquired_type) values ('d1000000-0000-0000-0000-000000000002', 'd2000000-0000-0000-0000-000000000001', 'purchase');
set local role authenticated;
set local request.jwt.claim.sub = 'd1000000-0000-0000-0000-000000000002';
select is((select custom_css from public.themes where id = 'd2000000-0000-0000-0000-000000000001'), '[data-theme-slot=app]{color:red}', 'the buyer reads the package');
select is(public.theme_object_allowed('theme-assets', 'd1000000-0000-0000-0000-000000000001/d2000000-0000-0000-0000-000000000001/v/assets/bg.png'), true, 'the buyer reads the assets');

select * from finish();
rollback;
