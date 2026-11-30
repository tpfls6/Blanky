-- Templates made from diary, reading and memo pages keep their page type and field names through
-- publish and install. Before this, the server snapshot dropped them and installs became empty pages.
-- Also limits samples in publish_template_version to the page's own collections, like publish_template.
-- Rollback: re-run the three function definitions from 20261027160000_template_marketplace.sql.

create or replace function public.publish_template(
  p_source_page_id uuid,
  p_name text,
  p_description text,
  p_category text,
  p_tags text[],
  p_thumbnail_url text,
  p_gallery text[],
  p_language text,
  p_guide text,
  p_sample_ids uuid[]
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_page public.user_pages;
  v_samples jsonb := '[]'::jsonb;
  v_snapshot jsonb;
  v_listing_id uuid;
  v_version_id uuid;
  v_status text := 'pending_review';
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  perform public.assert_https_url(p_thumbnail_url);
  perform public.assert_safe_template_text(coalesce(p_name, '') || ' ' || coalesce(p_description, '') || ' ' || coalesce(p_guide, ''));
  if p_language is distinct from 'en' and p_language is distinct from 'ko' then p_language := 'ko'; end if;
  select * into v_page from public.user_pages where id = p_source_page_id and user_id = auth.uid();
  if not found then raise exception 'Page not found'; end if;
  if p_sample_ids is not null and v_page.template is null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'collectionId', r.record_type_id,
      'title', r.title,
      'values', r.values
    )), '[]'::jsonb) into v_samples
    from public.custom_records r
    where r.user_id = auth.uid()
      and r.id = any(p_sample_ids)
      and r.record_type_id in (
        select (c->>'id')::uuid from jsonb_array_elements(coalesce(v_page.collections, '[]'::jsonb)) c
      );
  end if;
  v_snapshot := jsonb_build_object(
    'version', 1,
    'title', v_page.name,
    'icon', v_page.icon,
    'description', coalesce(v_page.description, ''),
    'blocks', case when v_page.template is null then v_page.blocks else '[]'::jsonb end,
    'collections', coalesce(v_page.collections, '[]'::jsonb),
    'samples', v_samples,
    'guide', coalesce(p_guide, '')
  );
  if v_page.template is not null then
    -- Diary, reading and memo pages: keep the page type and field names. Their entries are personal and are never published.
    v_snapshot := v_snapshot || jsonb_build_object('pageType', v_page.template, 'fieldLabels', coalesce(v_page.field_labels, '{}'::jsonb));
  end if;
  if octet_length(v_snapshot::text) > 200000 then raise exception 'Template too large'; end if;
  perform public.assert_safe_template_text(v_snapshot::text);
  insert into public.template_listings (
    creator_id, creator_name, name, description, thumbnail_url, gallery, category, tags, language, status, source_page_id
  ) values (
    auth.uid(),
    coalesce((select raw_user_meta_data->>'name' from auth.users where id = auth.uid()), 'Creator'),
    trim(p_name),
    coalesce(p_description, ''),
    coalesce(p_thumbnail_url, ''),
    coalesce(p_gallery, '{}'),
    coalesce(nullif(p_category, ''), 'free'),
    coalesce(p_tags, '{}'),
    p_language,
    v_status,
    p_source_page_id
  ) returning id into v_listing_id;
  insert into public.template_versions (listing_id, version, snapshot)
  values (v_listing_id, 1, v_snapshot)
  returning id into v_version_id;
  update public.template_listings set current_version_id = v_version_id where id = v_listing_id;
  return v_listing_id;
end $$;

create or replace function public.publish_template_version(p_listing_id uuid, p_source_page_id uuid, p_guide text, p_sample_ids uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_page public.user_pages;
  v_listing public.template_listings;
  v_samples jsonb := '[]'::jsonb;
  v_snapshot jsonb;
  v_version integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into v_listing from public.template_listings where id = p_listing_id and creator_id = auth.uid() for update;
  if not found then raise exception 'Listing not found'; end if;
  if v_listing.status = 'archived' then raise exception 'Listing archived'; end if;
  select * into v_page from public.user_pages where id = p_source_page_id and user_id = auth.uid();
  if not found then raise exception 'Page not found'; end if;
  if p_sample_ids is not null and v_page.template is null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'collectionId', r.record_type_id,
      'title', r.title,
      'values', r.values
    )), '[]'::jsonb) into v_samples
    from public.custom_records r
    where r.user_id = auth.uid()
      and r.id = any(p_sample_ids)
      and r.record_type_id in (
        select (c->>'id')::uuid from jsonb_array_elements(coalesce(v_page.collections, '[]'::jsonb)) c
      );
  end if;
  v_snapshot := jsonb_build_object(
    'version', 1,
    'title', v_page.name,
    'icon', v_page.icon,
    'description', coalesce(v_page.description, ''),
    'blocks', case when v_page.template is null then v_page.blocks else '[]'::jsonb end,
    'collections', coalesce(v_page.collections, '[]'::jsonb),
    'samples', v_samples,
    'guide', coalesce(p_guide, '')
  );
  if v_page.template is not null then
    -- Diary, reading and memo pages: keep the page type and field names. Their entries are personal and are never published.
    v_snapshot := v_snapshot || jsonb_build_object('pageType', v_page.template, 'fieldLabels', coalesce(v_page.field_labels, '{}'::jsonb));
  end if;
  if octet_length(v_snapshot::text) > 200000 then raise exception 'Template too large'; end if;
  perform public.assert_safe_template_text(v_snapshot::text);
  v_version := v_listing.current_version + 1;
  insert into public.template_versions (listing_id, version, snapshot) values (p_listing_id, v_version, v_snapshot);
  update public.template_listings
    set current_version = v_version,
        current_version_id = (select id from public.template_versions where listing_id = p_listing_id and version = v_version),
        status = case when status in ('published', 'unlisted') then status else 'pending_review' end
    where id = p_listing_id;
  return v_version;
end $$;


create or replace function public.install_template(p_listing_id uuid, p_request_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_listing public.template_listings;
  v_existing public.template_installs;
  v_page jsonb;
  v_collections jsonb;
  v_records jsonb;
  v_page_id uuid;
  v_sort integer;
  v_first boolean;
  rec jsonb;
  v_template text;
  v_labels jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'Request id required'; end if;
  select * into v_listing from public.template_listings where id = p_listing_id for update;
  if not found then raise exception 'Listing not found'; end if;
  if v_listing.status not in ('published', 'unlisted') and v_listing.creator_id is distinct from auth.uid() then
    raise exception 'Listing unavailable';
  end if;
  select * into v_existing from public.template_installs where user_id = auth.uid() and request_id = p_request_id;
  if found then
    return jsonb_build_object('pageId', v_existing.page_id, 'replayed', true);
  end if;
  if octet_length(coalesce(p_payload, '{}')::text) > 200000 then raise exception 'Template too large'; end if;
  perform public.assert_safe_template_text(coalesce(p_payload::text, ''));
  v_page := coalesce(p_payload->'page', '{}'::jsonb);
  v_template := case when v_page->>'template' in ('diary', 'reading', 'memo') then v_page->>'template' end;
  v_labels := case when v_template is not null and jsonb_typeof(v_page->'fieldLabels') = 'object' then v_page->'fieldLabels' else '{}'::jsonb end;
  v_collections := coalesce(p_payload->'collections', '[]'::jsonb);
  v_records := coalesce(p_payload->'records', '[]'::jsonb);
  if jsonb_typeof(v_collections) <> 'array' or jsonb_array_length(v_collections) > 12 then raise exception 'Invalid collections'; end if;
  if jsonb_typeof(v_records) <> 'array' or jsonb_array_length(v_records) > 20 then raise exception 'Invalid records'; end if;
  v_page_id := coalesce((v_page->>'id')::uuid, gen_random_uuid());
  select coalesce(max(sort), -1) + 1 into v_sort from public.user_pages where user_id = auth.uid() and kind = 'page';
  insert into public.user_pages (id, user_id, name, icon, description, sort, kind, schema_version, blocks, collections, template, field_labels)
  values (
    v_page_id,
    auth.uid(),
    coalesce(nullif(trim(v_page->>'name'), ''), v_listing.name),
    coalesce(nullif(v_page->>'icon', ''), 'StickyNote'),
    coalesce(v_page->>'description', v_listing.description),
    v_sort,
    'page',
    1,
    case when v_template is null then coalesce(v_page->'blocks', '[]'::jsonb) else '[]'::jsonb end,
    v_collections,
    v_template,
    v_labels
  )
  on conflict (id) do nothing;
  if exists (select 1 from public.user_pages where id = v_page_id and user_id is distinct from auth.uid()) then
    raise exception 'Page conflict';
  end if;
  if v_template is not null then
    -- The page's own entries (diary, books, memos) are records of a type with the page's id.
    insert into public.custom_record_types (id, user_id, name, icon, color, description, schema_version, version, schema)
    values (v_page_id, auth.uid(), coalesce(nullif(trim(v_page->>'name'), ''), v_listing.name), coalesce(nullif(v_page->>'icon', ''), 'StickyNote'),
      '#3A62B0', 'blanky:page:' || v_template || ':v1', 1, 1, '{"blocks":[]}'::jsonb)
    on conflict (id) do nothing;
  end if;
  for rec in select value from jsonb_array_elements(v_collections)
  loop
    insert into public.custom_record_types (id, user_id, name, icon, color, description, schema_version, version, schema)
    values (
      (rec->>'id')::uuid,
      auth.uid(),
      coalesce(rec->>'name', '컬렉션'),
      coalesce(rec->>'icon', 'StickyNote'),
      coalesce(rec->>'color', '#3A62B0'),
      coalesce(rec->>'description', ''),
      1,
      1,
      jsonb_build_object('blocks', coalesce(rec->'blocks', '[]'::jsonb))
    )
    on conflict (id) do nothing;
  end loop;
  for rec in select value from jsonb_array_elements(v_records)
  loop
    insert into public.custom_records (id, user_id, record_type_id, title, template_version, values)
    values (
      coalesce((rec->>'id')::uuid, gen_random_uuid()),
      auth.uid(),
      (rec->>'typeId')::uuid,
      coalesce(rec->>'title', ''),
      1,
      coalesce(rec->'values', '{}'::jsonb)
    )
    on conflict (id) do nothing;
  end loop;
  select not exists (
    select 1 from public.template_installs where user_id = auth.uid() and listing_id = p_listing_id
  ) into v_first;
  insert into public.template_installs (user_id, listing_id, version_id, page_id, request_id)
  values (auth.uid(), p_listing_id, v_listing.current_version_id, v_page_id, p_request_id);
  if v_first then
    update public.template_listings set install_count = install_count + 1 where id = p_listing_id;
  end if;
  return jsonb_build_object('pageId', v_page_id, 'replayed', false);
end $$;

