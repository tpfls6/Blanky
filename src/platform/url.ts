// Pure helpers for addresses that leave the app (invite links, share links, email redirects).
// Kept free of browser and Capacitor imports so they can be unit tested.

export const DEFAULT_PUBLIC_ORIGIN = 'https://myblanky.vercel.app'

/**
 * Address other people (or an email client) can open. Inside the Android app the page origin is
 * https://localhost, which works nowhere else, so links point at the deployed web app instead.
 */
export function publicUrlFor(path: string, env: { native: boolean; origin: string; publicOrigin?: string }): string {
  const origin = env.native ? (env.publicOrigin?.trim() || DEFAULT_PUBLIC_ORIGIN) : env.origin
  const base = origin.replace(/\/+$/, '')
  return path ? base + (path.startsWith('/') ? path : '/' + path) : base
}
