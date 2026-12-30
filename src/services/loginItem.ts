import { invoke } from "@tauri-apps/api/core";
import { IS_APP_STORE } from "@/constants/appStore";

/** Whether sndmail opens at login. The App Store build has its own way to do it. */
export async function isLoginItemEnabled(): Promise<boolean> {
  if (IS_APP_STORE) return invoke<boolean>("login_item_enabled");
  const { isEnabled } = await import("@tauri-apps/plugin-autostart");
  return isEnabled();
}

export async function setLoginItemEnabled(enabled: boolean): Promise<void> {
  if (IS_APP_STORE) return invoke("login_item_set", { enabled });
  const { enable, disable } = await import("@tauri-apps/plugin-autostart");
  await (enabled ? enable() : disable());
}
