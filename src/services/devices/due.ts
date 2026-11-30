/** Report again when the build changed or the last report is older than this. */
export const DEVICE_TOUCH_INTERVAL = 12 * 60 * 60 * 1000

/** `seen` is "<version>|<epoch ms>" from the last successful report on this device. */
export function deviceTouchDue(seen: string | null, version: string, now: number): boolean {
  if (!seen) return true
  const [lastVersion, at] = seen.split('|')
  const time = Number(at)
  return lastVersion !== version || !Number.isFinite(time) || now - time >= DEVICE_TOUCH_INTERVAL
}
