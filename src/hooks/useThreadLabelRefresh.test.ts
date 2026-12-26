import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useThreadLabelRefresh } from "./useThreadLabelRefresh";
import { getThreadLabelIds } from "@/services/db/threads";
import { useThreadStore, type Thread } from "@/stores/threadStore";

vi.mock("@/services/db/threads", () => ({ getThreadLabelIds: vi.fn() }));

const labels = () => useThreadStore.getState().cachedThreads.get("t")?.labelIds;

beforeEach(() => {
  const thread = { id: "t", accountId: "a", labelIds: ["INBOX", "Label_1"] } as Thread;
  // Opened from a search or the contact sidebar: not in the list
  useThreadStore.setState({ threads: [], threadMap: new Map(), cachedThreads: new Map([["t", thread]]) });
});

it("shows label changes made on the server on the open email", async () => {
  renderHook(() => useThreadLabelRefresh("a", "t"));
  vi.mocked(getThreadLabelIds).mockResolvedValue(["INBOX", "Label_2"]);
  window.dispatchEvent(new Event("sndmail-sync-done"));
  await waitFor(() => expect(labels()).toEqual(["INBOX", "Label_2"]));
});

it("leaves the email alone when nothing changed", async () => {
  renderHook(() => useThreadLabelRefresh("a", "t"));
  const before = useThreadStore.getState().cachedThreads;
  vi.mocked(getThreadLabelIds).mockResolvedValue(["Label_1", "INBOX"]);
  window.dispatchEvent(new Event("sndmail-sync-done"));
  await new Promise((done) => setTimeout(done));
  expect(useThreadStore.getState().cachedThreads).toBe(before);
});
