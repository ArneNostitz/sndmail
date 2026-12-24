import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/scheduledEmails", () => ({
  claimScheduledEmail: vi.fn(async () => true),
  failInterruptedScheduledEmails: vi.fn(async () => 0),
  getPendingScheduledEmails: vi.fn(async () => []),
  updateScheduledEmailStatus: vi.fn(async () => {}),
}));
vi.mock("../db/connection", () => ({
  selectFirstBy: vi.fn(async () => ({ message_id_header: "<original@x>", references_header: null })),
}));
vi.mock("../db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn(async () => [{ email: "alias@example.com", display_name: "Alias Name" }]),
}));
vi.mock("../emailActions", () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(async () => ({ id: "acct", email: "me@example.com", provider: "imap" })),
}));

import {
  claimScheduledEmail,
  failInterruptedScheduledEmails,
  getPendingScheduledEmails,
  updateScheduledEmailStatus,
  type DbScheduledEmail,
} from "../db/scheduledEmails";
import { sendEmail } from "../emailActions";
import { useToastStore } from "@/stores/toastStore";
import { checkScheduledEmails } from "./scheduledSendManager";

const row: DbScheduledEmail = {
  id: "s1",
  account_id: "acct",
  to_addresses: "a@example.com, b@example.com",
  cc_addresses: null,
  bcc_addresses: null,
  subject: "Later",
  body_html: "<p>Hi</p>",
  reply_to_message_id: null,
  thread_id: null,
  scheduled_at: 1,
  signature_id: null,
  attachment_paths: null,
  status: "pending",
  created_at: 1,
  from_email: "alias@example.com",
  request_read_receipt: 1,
  error_message: null,
};
const sentMime = () => {
  const raw = vi.mocked(sendEmail).mock.calls[0]![1];
  return atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
};

describe("checkScheduledEmails", () => {
  // First: recovery runs once per session
  it("flags mail interrupted by a quit, once", async () => {
    vi.mocked(failInterruptedScheduledEmails).mockResolvedValueOnce(1);
    await checkScheduledEmails();
    await checkScheduledEmails();
    expect(failInterruptedScheduledEmails).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts[0]?.title).toBe("A scheduled email may not have been sent");
  });

  describe("sending", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      useToastStore.getState().clear();
      vi.mocked(getPendingScheduledEmails).mockResolvedValueOnce([row]);
    });

    it("goes through the provider-neutral send, from the chosen address", async () => {
      await checkScheduledEmails();
      expect(sendEmail).toHaveBeenCalledWith("acct", expect.any(String), undefined);
      expect(sentMime()).toMatch(/^From: .*alias@example\.com/m);
      expect(sentMime()).toContain("Disposition-Notification-To");
      expect(updateScheduledEmailStatus).toHaveBeenCalledWith("s1", "sent");
    });

    it("names the sender and threads a scheduled reply", async () => {
      vi.mocked(getPendingScheduledEmails).mockReset().mockResolvedValueOnce([
        { ...row, reply_to_message_id: "m1", thread_id: "t1" },
      ]);
      await checkScheduledEmails();
      expect(sentMime()).toContain("From: Alias Name <alias@example.com>\r\n");
      expect(sentMime()).toContain("In-Reply-To: <original@x>\r\nReferences: <original@x>\r\n");
    });

    it("skips mail that was edited or deleted in the meantime", async () => {
      vi.mocked(claimScheduledEmail).mockResolvedValueOnce(false);
      await checkScheduledEmails();
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it("keeps the reason of a refusal and tells the user", async () => {
      vi.mocked(sendEmail).mockResolvedValueOnce({ success: false, error: "550 refused" });
      await checkScheduledEmails();
      expect(updateScheduledEmailStatus).toHaveBeenCalledWith("s1", "failed", "550 refused");
      expect(useToastStore.getState().toasts[0]?.title).toBe("Scheduled email not sent");
    });
  });
});
