import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => false) }));
vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => {}),
  getSecureSetting: vi.fn(async () => null),
  setSecureSetting: vi.fn(async () => {}),
}));
vi.mock("../AccountDetail", () => ({
  PROVIDER_LABELS: { gmail_api: "Gmail", imap: "IMAP", caldav: "CalDAV" },
  AccountDetail: ({ account, onBack }: { account: { id: string }; onBack: () => void }) => (
    <div>
      <span>detail:{account.id}</span>
      <button onClick={onBack}>back to accounts</button>
    </div>
  ),
}));
vi.mock("../BackgroundHelperSection", () => ({ BackgroundHelperSection: () => <div>background helper</div> }));
vi.mock("../CommonplaceSection", () => ({ CommonplaceSection: () => <div>commonplace</div> }));
vi.mock("../SyncOfflineSection", () => ({
  SyncOfflineSection: () => <div>sync and offline</div>,
}));

import { useAccountStore } from "@/stores/accountStore";
import { useIdleStatusStore } from "@/stores/idleStatusStore";
import { useUIStore } from "@/stores/uiStore";
import { AccountsTab } from "./AccountsTab";

const account = {
  id: "gmail-1",
  email: "me@example.com",
  displayName: "Me",
  avatarUrl: null,
  isActive: true,
  provider: "gmail_api",
};

describe("AccountsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.setState({ settingsAddAccountPending: false });
    useAccountStore.setState({ accounts: [account] });
  });

  it("opens one account's settings and comes back to the list", async () => {
    render(<AccountsTab />);

    fireEvent.click(await screen.findByRole("button", { name: /me@example.com/ }));
    expect(screen.getByText("detail:gmail-1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "back to accounts" }));
    await waitFor(() => expect(screen.queryByText("detail:gmail-1")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /me@example.com/ })).toBeInTheDocument();
  });

  it("keeps the list-level settings on the list", () => {
    render(<AccountsTab />);

    expect(screen.getByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("background helper")).toBeInTheDocument();
    expect(screen.getByText("Mail on this computer")).toBeInTheDocument();
    expect(screen.getByText("Google API")).toBeInTheDocument();
    expect(screen.getByText("sync and offline")).toBeInTheDocument();
  });

  it("says on the account itself when it is not receiving mail", () => {
    useIdleStatusStore.getState().setStatus("gmail-1", "failed", "provider authentication failed");
    render(<AccountsTab />);

    expect(screen.getByRole("button", { name: /me@example.com/ })).toHaveTextContent("Not receiving new mail");
    useIdleStatusStore.getState().clearAll();
  });

  it("answers a request to add an account from outside settings", async () => {
    useUIStore.setState({ settingsAddAccountPending: true });
    render(<AccountsTab />);

    await waitFor(() => expect(useUIStore.getState().settingsAddAccountPending).toBe(false));
    expect(await screen.findByText("Add Account")).toBeInTheDocument();
  });

  it("opens the Google setup guide again after the first setup", async () => {
    render(<AccountsTab />);

    fireEvent.click(screen.getByText("Google API"));
    fireEvent.click(screen.getByRole("button", { name: "Show setup guide" }));
    expect(await screen.findByText("Connect Gmail")).toBeInTheDocument();
  });
});
