-- Which app builds people actually run, per signed-in device: used to decide when older apps can be
-- retired before a data format change (page schema v2). Stores only a random device id the app makes
-- itself, the build version, the platform and timestamps: no user agent, IP, model or push token.
-- user_preferences is not used: any change there clears planner approvals (lock_planner_owner).
-- Rollback: drop table public.client_devices;

create table if not exists public.client_devices (
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id uuid not null,
  platform text not null check (platform in ('web', 'pwa', 'android')),
  app_version text not null check (length(app_version) between 1 and 64),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  primary key (user_id, device_id)
);

alter table public.client_devices enable row level security;

drop policy if exists client_devices_owner on public.client_devices;
create policy client_devices_owner on public.client_devices for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.client_devices to authenticated;

create index if not exists client_devices_seen_idx on public.client_devices (last_seen_at desc);
