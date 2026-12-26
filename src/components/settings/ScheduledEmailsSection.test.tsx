import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/services/db/scheduledEmails", () => ({
  listScheduledEmails: vi.fn(),
  getScheduledEmail: vi.fn(),
  deleteScheduledEmail: vi.fn(async () => true),
}));
vi.mock("@/services/emailActions", () => ({}));

import {
  deleteScheduledEmail,
  getScheduledEmail,
  listScheduledEmails,
  type DbScheduledEmail,
} from "@/services/db/scheduledEmails";
import { useComposerStore } from "@/stores/composerStore";
import { useUIStore } from "@/stores/uiStore";
import { appendSignature } from "@/utils/signatureBlock";
import { ScheduledEmailsSection } from "./ScheduledEmailsSection";

const row = {
  id: "s1",
  account_id: "acct",
  to_addresses: "a@example.com, b@example.com",
  cc_addresses: null,
  bcc_addresses: null,
  subject: "Later",
  body_html: appendSignature("<p>Hi</p>", "<p>Me</p>"),
  reply_to_message_id: null,
  thread_id: null,
  scheduled_at: 1,
  attachment_paths: JSON.stringify([{ filename: "a.txt", mimeType: "text/plain", content: btoa("hello") }]),
  status: "failed",
  from_email: "alias@example.com",
  request_read_receipt: 0,
  error_message: "550 refused",
} as DbScheduledEmail;

describe("ScheduledEmailsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listScheduledEmails).mockResolvedValue([row]);
    vi.mocked(getScheduledEmail).mockResolvedValue(row);
    useComposerStore.getState().closeComposer();
    useUIStore.setState({ settingsOpen: true });
  });

  it("shows why a mail was not sent", async () => {
    render(<ScheduledEmailsSection />);
    expect(await screen.findByText("Not sent: 550 refused")).toBeInTheDocument();
  });

  it("Edit takes it off the schedule and reopens it without the signature", async () => {
    render(<ScheduledEmailsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Later" }));

    await waitFor(() => expect(useComposerStore.getState().isOpen).toBe(true));
    expect(deleteScheduledEmail).toHaveBeenCalledWith("s1");
    expect(useComposerStore.getState()).toMatchObject({
      to: ["a@example.com", "b@example.com"],
      bodyHtml: "<p>Hi</p>",
      fromEmail: "alias@example.com",
      accountId: "acct",
    });
    expect(useComposerStore.getState().attachments[0]).toMatchObject({ filename: "a.txt", size: 5 });
    expect(useUIStore.getState().settingsOpen).toBe(false);
  });

  it("does not open a mail that is already being sent", async () => {
    vi.mocked(deleteScheduledEmail).mockResolvedValueOnce(false);
    render(<ScheduledEmailsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Later" }));
    await waitFor(() => expect(deleteScheduledEmail).toHaveBeenCalled());
    await waitFor(() => expect(listScheduledEmails).toHaveBeenCalledTimes(2));
    expect(useComposerStore.getState().isOpen).toBe(false);
  });
});
