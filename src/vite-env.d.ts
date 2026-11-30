interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  /** Deployed web address used for links made inside the Android app. */
  readonly VITE_PUBLIC_APP_URL?: string
}

/** Build id injected by vite.config.ts (date + commit). */
declare const __APP_VERSION__: string
