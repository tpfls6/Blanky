// Single place for what differs between the web/PWA build and the Capacitor Android app.
// Screens and services ask this module instead of checking Capacitor or window.location themselves.
import { Capacitor } from '@capacitor/core'
import { publicUrlFor } from './url.ts'

export type PlatformKind = 'web' | 'pwa' | 'android'

/** True inside the Capacitor Android app (files ship in the APK, origin is https://localhost). */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

export function platformKind(): PlatformKind {
  if (isNativeApp()) return 'android'
  return typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches ? 'pwa' : 'web'
}

/** A link that works outside this device: shared links, invites, email confirmation redirects. */
export function publicUrl(path = ''): string {
  return publicUrlFor(path, { native: isNativeApp(), origin: window.location.origin, publicOrigin: import.meta.env.VITE_PUBLIC_APP_URL })
}

/**
 * Where Google sign-in returns. The Android app still uses its own origin, which the WebView blocks;
 * a deep link replaces this in the Android sign-in work (plan step 8).
 */
export function authRedirectUrl(): string {
  return `${window.location.origin}/`
}
