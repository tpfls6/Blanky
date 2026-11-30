-- Paid themes: only the creator and users entitled to the theme (a user_themes row, which clients
-- cannot insert themselves) may read its package, custom CSS and asset files. Free themes are unchanged.
-- The store still lists paid themes through store_paid_themes(), which returns listing fields only.
--
-- Rollback:
--   drop policy themes_read on public.themes;
--   create policy themes_read on public.themes for select to authenticated using(visibility='public' or creator_id=auth.uid());
--   drop function public.store_paid_themes();
--   restore theme_object_read and can_read_theme_object from 20261102120000_account_deletion.sql

drop policy if exists themes_read on public.themes;
create policy themes_read on public.themes for select to authenticated
  using (creator_id = auth.uid() or (visibility = 'public' and pricing_type = 'free'));
-- Entitled users keep reading through themes_installed_read (user_themes row).

create or replace function public.store_paid_themes()
returns table (
  id uuid, creator_id uuid, creator_name text, name text, description text, thumbnail_url text,
  category text, tags text[], visibility text, pricing_type text, price integer, theme_config jsonb,
  theme_type text, format_version integer, package_version text, preview_images text[],
  download_count integer, rating_average numeric, rating_count integer, created_at timestamptz, updated_at timestamptz
) language sql stable security definer set search_path = public as $$
  select t.id, t.creator_id, t.creator_name, t.name, t.description, t.thumbnail_url,
    t.category, t.tags, t.visibility, t.pricing_type, t.price, t.theme_config,
    t.theme_type, t.format_version, t.package_version, t.preview_images,
    t.download_count, t.rating_average, t.rating_count, t.created_at, t.updated_at
  from public.themes t
  where t.visibility = 'public' and t.pricing_type = 'paid' and auth.uid() is not null
  order by t.created_at desc
$$;
revoke all on function public.store_paid_themes() from public, anon;
grant execute on function public.store_paid_themes() to authenticated;

-- Storage: decides with the theme row itself (security definer), since the caller may not see a paid row.
-- Previews of any public theme stay readable for the store; assets and packages need entitlement.
create or replace function public.theme_object_allowed(bucket text, object_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    split_part(object_name, '/', 1) = auth.uid()::text
    or exists (
      select 1 from public.themes t
      where t.id::text = split_part(object_name, '/', 2)
        and coalesce(t.creator_id::text, split_part(object_name, '/', 1)) = split_part(object_name, '/', 1)
        and (
          t.creator_id = auth.uid()
          or exists (select 1 from public.user_themes u where u.theme_id = t.id and u.user_id = auth.uid())
          or (t.visibility = 'public' and (t.pricing_type = 'free' or bucket = 'theme-previews'))
        )
    )
  )
$$;
revoke all on function public.theme_object_allowed(text, text) from public, anon;
grant execute on function public.theme_object_allowed(text, text) to authenticated;

drop policy if exists theme_object_read on storage.objects;
create policy theme_object_read on storage.objects for select to authenticated
  using (bucket_id in ('theme-assets', 'theme-previews', 'theme-packages') and public.theme_object_allowed(bucket_id, objects.name));
