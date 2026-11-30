-- An app that only understands an older page schema must not change a page saved by a newer app.
-- Older apps keep the stored schema_version when they save, but drop the blocks and props they cannot
-- read, so the version number alone cannot tell them apart. Apps from this release on send the page
-- schema they understand in the x-blanky-page-schema request header (page writes only); a write without
-- it counts as schema 1. Every page today is schema 1, so no current user is affected.
-- Database maintenance and SECURITY DEFINER functions (template install) run as other roles and pass.
-- Rollback: drop trigger user_pages_keep_schema on public.user_pages; drop function public.keep_user_page_schema();
create or replace function public.keep_user_page_schema() returns trigger
language plpgsql set search_path = public as $$
declare
  v_header text := nullif(current_setting('request.headers', true), '')::json->>'x-blanky-page-schema';
  v_client integer := case when v_header ~ '^[0-9]{1,4}$' then v_header::integer else 1 end;
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if old.schema_version > v_client then
    raise exception 'Page % was saved by a newer app version', old.id
      using errcode = 'P0001', hint = 'Update the app to edit this page.';
  end if;
  if tg_op = 'UPDATE' and new.schema_version < old.schema_version then
    raise exception 'Page % cannot go back to an older schema', old.id
      using errcode = 'P0001', hint = 'Update the app to edit this page.';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists user_pages_keep_schema on public.user_pages;
create trigger user_pages_keep_schema before update or delete on public.user_pages
  for each row execute function public.keep_user_page_schema();
