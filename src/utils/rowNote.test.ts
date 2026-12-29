import { describe, expect, it } from "vitest";
import {
  ARCHIVE_NOTE,
  DELETE_NOTE,
  SPAM_NOTE,
  TRASH_NOTE,
  doneText,
  moveNote,
  trashSomeNote,
} from "./rowNote";

describe("moveNote", () => {
  it("names the folder the way the sidebar does", () => {
    expect(moveNote("Label_1", [{ id: "Label_1", name: "Receipts" }]).text).toBe("Moving to Receipts");
    expect(moveNote("INBOX").text).toBe("Moving to Inbox");
    expect(moveNote("Archive/2026/Taxes").text).toBe("Moving to Taxes");
  });

  it("says Trash and Spam as what they are", () => {
    expect(moveNote("TRASH")).toBe(TRASH_NOTE);
    expect(moveNote("SPAM")).toBe(SPAM_NOTE);
  });
});

it("counts the emails when only part of a conversation goes", () => {
  expect(trashSomeNote(1).text).toBe("Moving 1 email to Trash");
  expect(trashSomeNote(3).text).toBe("Moving 3 emails to Trash");
});

it("says afterwards what was done", () => {
  expect(doneText(ARCHIVE_NOTE, 1)).toBe("Conversation archived");
  expect(doneText(TRASH_NOTE, 12)).toBe("12 conversations moved to Trash");
  expect(doneText(DELETE_NOTE, 1, "email")).toBe("Email deleted permanently");
  expect(doneText(moveNote("INBOX"), 2)).toBe("2 conversations moved to Inbox");
});
