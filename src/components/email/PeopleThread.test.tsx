import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, vi } from "vitest";
import type { DbMessage } from "@/services/db/messages";

const getMessagesWithPeople = vi.hoisted(() => vi.fn());
const nav = vi.hoisted(() => ({ navigateToPeople: vi.fn(), navigateToThread: vi.fn() }));
vi.mock("@/services/db/messages", () => ({ getMessagesWithPeople }));
vi.mock("@/router/navigate", () => nav);
const deletePeople = vi.hoisted(() => vi.fn());
vi.mock("@/services/deleteMail", () => ({ deletePeople }));
vi.mock("@/hooks/useOwnAddresses", () => {
  const own = new Set(["me@home.org"]);
  return { useOwnAddresses: () => own };
});
vi.mock("@/services/db/settings", () => ({ getSetting: async () => "true" }));
vi.mock("@/services/db/imageAllowlist", () => ({ getAllowlistedSenders: async () => new Set() }));
vi.mock("@/services/threads/openThread", () => ({ cacheThreadForOpening: async () => true }));
vi.mock("@/services/threads/recoverMissingBodies", () => ({ recoverMissingBodies: async () => false }));
vi.mock("./RawMessageModal", () => ({ RawMessageModal: () => null }));
vi.mock("./MessageItem", () => ({
  MessageItem: ({ message, collapsed, onToggleCollapse }: { message: DbMessage; collapsed: boolean; onToggleCollapse: () => void }) => (
    <button data-testid={message.id} data-open={!collapsed} onClick={onToggleCollapse}>{message.id}</button>
  ),
}));

import { PeopleThread } from "./PeopleThread";
import { useAccountStore, type Account } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";

const mail = (id: string, from: string, date: number) => ({
  id, account_id: "a", thread_id: `t-${id}`, date, subject: `Subject ${id}`,
  from_address: from, to_addresses: from === "me@home.org" ? "sam@acme.com" : "me@home.org",
  cc_addresses: null, body_html: "<p>x</p>", body_text: null,
}) as DbMessage;

const open = () => Object.fromEntries(
  screen.getAllByTestId(/^(them|mine)/).map((el) => [el.textContent, el.dataset["open"] === "true"]),
);

beforeEach(() => {
  vi.clearAllMocks();
  getMessagesWithPeople.mockResolvedValue([
    mail("them2", "sam@acme.com", 3), mail("mine", "me@home.org", 2), mail("them1", "sam@acme.com", 1),
  ]);
  useAccountStore.setState({ accounts: [{ id: "a", email: "me@home.org", isActive: true, provider: "gmail_api" } as Account] });
  useUIStore.setState({ threadViewMode: "classic" });
});

it("opens their mail and folds the user's, and each control does what it says", async () => {
  render(<PeopleThread people="sam@acme.com" />);
  await screen.findByTestId("mine");
  const senderOnly = { them2: true, mine: false, them1: true };
  expect(open()).toEqual(senderOnly);

  fireEvent.click(screen.getByText("Unfold all"));
  expect(open()).toEqual({ them2: true, mine: true, them1: true });
  fireEvent.click(screen.getByText("Collapse all"));
  expect(open()).toEqual({ them2: false, mine: false, them1: false });
  // A single message is an exception until the next control is used
  fireEvent.click(screen.getByTestId("mine"));
  expect(open()).toEqual({ them2: false, mine: true, them1: false });
  fireEvent.click(screen.getByText("Unfold sender"));
  expect(open()).toEqual(senderOnly);
});

it("keeps folding through a background sync", async () => {
  render(<PeopleThread people="sam@acme.com" />);
  await screen.findByTestId("mine");
  fireEvent.click(screen.getByText("Collapse all"));
  act(() => { window.dispatchEvent(new Event("sndmail-sync-done")); });
  await waitFor(() => expect(getMessagesWithPeople).toHaveBeenCalledTimes(2));
  expect(open()).toEqual({ them2: false, mine: false, them1: false });
});

it("loads earlier mail from after the last one", async () => {
  getMessagesWithPeople.mockResolvedValueOnce(
    Array.from({ length: 25 }, (_, i) => mail(`them${100 - i}`, "sam@acme.com", 100 - i)),
  );
  render(<PeopleThread people="sam@acme.com" />);
  getMessagesWithPeople.mockResolvedValueOnce([mail("them1", "sam@acme.com", 1)]);
  fireEvent.click(await screen.findByText("Load earlier emails"));
  await screen.findByTestId("them1");
  expect(getMessagesWithPeople.mock.calls[1]![4]).toEqual({ date: 76, id: "them76" });
  expect(screen.queryByText("Load earlier emails")).not.toBeInTheDocument();
});

it("widens to the host, adds another, and refuses nonsense", async () => {
  render(<PeopleThread people="sam@acme.com" />);
  await screen.findByTestId("mine");
  fireEvent.click(screen.getByText("everyone at @acme.com"));
  expect(nav.navigateToPeople).toHaveBeenLastCalledWith(["sam@acme.com", "acme.com"]);

  const input = screen.getByLabelText("Add sender or host");
  fireEvent.change(input, { target: { value: "nonsense" } });
  fireEvent.submit(input);
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(nav.navigateToPeople).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: "@beta.io" } });
  fireEvent.submit(input);
  expect(nav.navigateToPeople).toHaveBeenLastCalledWith(["sam@acme.com", "beta.io"]);
});

it("deletes the person, and asks about replies only with ⌥", async () => {
  render(<PeopleThread people="sam@acme.com" />);
  await screen.findByTestId("mine");
  fireEvent.click(screen.getByLabelText("Delete all emails from them"));
  expect(deletePeople).toHaveBeenLastCalledWith(["sam@acme.com"], { offerReplies: false });
  fireEvent.keyDown(window, { key: "Alt", altKey: true });
  fireEvent.click(screen.getByLabelText("Delete all emails with replies"), { altKey: true });
  expect(deletePeople).toHaveBeenLastCalledWith(["sam@acme.com"], { offerReplies: true });
  fireEvent.keyUp(window, { key: "Alt" });
});

it("does not offer a public mail host", async () => {
  getMessagesWithPeople.mockResolvedValue([]);
  render(<PeopleThread people="sam@gmail.com" />);
  await screen.findByText("No emails from sam@gmail.com.");
  expect(screen.queryByText(/everyone at/)).not.toBeInTheDocument();
});

it("says so when the mail cannot be read", async () => {
  getMessagesWithPeople.mockRejectedValue(new Error("database is locked"));
  render(<PeopleThread people="sam@acme.com" />);
  expect(await screen.findByText("database is locked")).toBeInTheDocument();
});
