import { describe, it, expect, vi, beforeEach } from "vitest";
import { deleteDraftsForThread } from "./draftDeletion";

const mockDeleteThread = vi.fn().mockResolvedValue(undefined);

let mockClient: { listDrafts: ReturnType<typeof vi.fn>; deleteDraft: ReturnType<typeof vi.fn> };
let mockProvider: { type: string; deleteDraft: ReturnType<typeof vi.fn> };
const mockSelect = vi.fn();

vi.mock("./tokenManager", () => ({ getGmailClient: vi.fn(async () => mockClient) }));
vi.mock("../email/providerFactory", () => ({ getEmailProvider: vi.fn(async () => mockProvider) }));
vi.mock("../db/connection", () => ({ getDb: vi.fn(async () => ({ select: mockSelect })) }));
vi.mock("../imap/messageHelper", () => ({ findSpecialFolder: vi.fn(async () => "Entwürfe") }));

vi.mock("../db/threads", () => ({
  deleteThread: (...args: unknown[]) => mockDeleteThread(...args),
}));

function createMockClient(drafts: { id: string; message: { id: string; threadId: string } }[]) {
  mockClient = {
    listDrafts: vi.fn().mockResolvedValue(drafts),
    deleteDraft: vi.fn().mockResolvedValue(undefined),
  };
  return mockClient;
}

describe("deleteDraftsForThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProvider = { type: "gmail_api", deleteDraft: vi.fn() };
  });

  it("should delete all drafts belonging to the thread", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-A" } },
      { id: "draft-2", message: { id: "msg-2", threadId: "thread-A" } },
      { id: "draft-3", message: { id: "msg-3", threadId: "thread-B" } },
    ]);

    await deleteDraftsForThread("account-1", "thread-A");

    expect(client.listDrafts).toHaveBeenCalledOnce();
    expect(client.deleteDraft).toHaveBeenCalledTimes(2);
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-1");
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-2");
  });

  it("should not delete drafts from other threads", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-B" } },
      { id: "draft-2", message: { id: "msg-2", threadId: "thread-C" } },
    ]);

    await deleteDraftsForThread("account-1", "thread-A");

    expect(client.deleteDraft).not.toHaveBeenCalled();
  });

  it("should delete the thread from local DB after deleting drafts", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-A" } },
    ]);

    await deleteDraftsForThread("account-1", "thread-A");

    expect(mockDeleteThread).toHaveBeenCalledWith("account-1", "thread-A");
  });

  it("should delete from local DB even when there are no matching drafts", async () => {
    const client = createMockClient([]);

    await deleteDraftsForThread("account-1", "thread-A");

    expect(client.deleteDraft).not.toHaveBeenCalled();
    expect(mockDeleteThread).toHaveBeenCalledWith("account-1", "thread-A");
  });

  it("should handle single draft in thread", async () => {
    const client = createMockClient([
      { id: "draft-X", message: { id: "msg-X", threadId: "thread-A" } },
    ]);

    await deleteDraftsForThread("acc-2", "thread-A");

    expect(client.deleteDraft).toHaveBeenCalledOnce();
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-X");
    expect(mockDeleteThread).toHaveBeenCalledWith("acc-2", "thread-A");
  });

  it("deletes only the messages in the Drafts folder on IMAP", async () => {
    mockProvider = { type: "imap", deleteDraft: vi.fn() };
    mockSelect.mockResolvedValue([
      { id: "imap-a-INBOX-1", imap_folder: "INBOX" },
      { id: "imap-a-Entwürfe-2", imap_folder: "Entwürfe" },
    ]);

    await deleteDraftsForThread("account-1", "thread-A");

    expect(mockProvider.deleteDraft.mock.calls).toEqual([["imap-a-Entwürfe-2"]]);
    expect(mockDeleteThread).not.toHaveBeenCalled();
  });
});
