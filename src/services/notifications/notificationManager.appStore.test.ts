import { it, expect, vi } from "vitest";

const { mockReportError, mockPlugin } = vi.hoisted(() => ({ mockReportError: vi.fn(), mockPlugin: vi.fn() }));

vi.mock("@/constants/appStore", () => ({ IS_APP_STORE: true }));
vi.mock("./nativeNotifications", () => ({
  nativeNotificationsAvailable: () => Promise.resolve(true),
  requestNativePermission: () =>
    Promise.reject(new Error("Notifications are not allowed for this application")),
}));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: mockPlugin }));
vi.mock("../db/settings", () => ({ getSetting: () => Promise.resolve(null) }));
vi.mock("@/stores/toastStore", () => ({ reportError: mockReportError, notify: vi.fn() }));

import { initNotifications, getNotificationBackend } from "./notificationManager";

it("shows no error at start in the store build when notifications were not allowed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await initNotifications();
  expect(mockReportError).not.toHaveBeenCalled();
  expect(mockPlugin).not.toHaveBeenCalled();
  expect(getNotificationBackend()).toBe("off");
});
