-- An app that only understands an older page schema must not overwrite a page saved by a newer app:
-- its copy would be missing whatever it could not read. Newer apps raise schema_version; this keeps it
-- from going back down. Rollback: drop trigger user_pages_keep_schema on public.user_pages;
-- drop function public.keep_user_page_schema();
create or replace function public.keep_user_page_schema() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.schema_version < old.schema_version then
    raise exception 'Page % was saved by a newer app version', old.id
      using errcode = 'P0001', hint = 'Update the app to edit this page.';
  end if;
  return new;
end $$;

drop trigger if exists user_pages_keep_schema on public.user_pages;
create trigger user_pages_keep_schema before update on public.user_pages
  for each row execute function public.keep_user_page_schema();
