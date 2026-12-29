/**
 * True in the Mac App Store build (`npm run build:appstore`). That build runs
 * in Apple's sandbox: no background helper, no Things or Obsidian, no lasting
 * access to a folder the user picked, and updates come from the store.
 */
export const IS_APP_STORE = import.meta.env.VITE_APP_STORE === "true";

/** True in a sandbox trial (`npm run build:appstore -- --trial`), which has no mail in it. */
export const IS_TRIAL_COPY = import.meta.env.VITE_TRIAL_COPY === "true";
