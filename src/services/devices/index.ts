// Records which app build this signed-in device runs (see migration 20261130120000_client_devices).
// Only a random device id kept in this browser, the build, the platform and the time are sent.
import { platformKind } from '../../platform/index.ts'
import { getSupabaseClient, isSupabaseConfigured } from '../supabase/client.ts'
import { deviceTouchDue } from './due.ts'

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'

function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* private mode: the device is counted again next time */ }
}

function deviceId(): string {
  const saved = read('blanky.deviceId')
  if (saved && /^[0-9a-f-]{36}$/i.test(saved)) return saved
  const id = crypto.randomUUID()
  write('blanky.deviceId', id)
  return id
}

export async function touchClientDevice(userId: string): Promise<void> {
  if (!isSupabaseConfigured) return
  const seenKey = 'blanky.deviceSeen.' + userId
  const now = Date.now()
  if (!deviceTouchDue(read(seenKey), APP_VERSION, now)) return
  const { error } = await (getSupabaseClient().from as unknown as (table: string) => { upsert: (row: object) => Promise<{ error: unknown }> })('client_devices').upsert({
    user_id: userId,
    device_id: deviceId(),
    platform: platformKind(),
    app_version: APP_VERSION,
    last_seen_at: new Date(now).toISOString(),
  })
  // A database without the table yet (or offline) is ignored; the next start tries again.
  if (!error) write(seenKey, APP_VERSION + '|' + now)
}
