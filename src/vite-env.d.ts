/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google OAuth client baked in at build time (from the untracked `.env`). */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_CLIENT_SECRET?: string;
  /** "true" in the Mac App Store build, see src/constants/appStore.ts */
  readonly VITE_APP_STORE?: string;
  /** "true" in a sandbox trial copy */
  readonly VITE_TRIAL_COPY?: string;
}
