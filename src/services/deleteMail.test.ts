// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let db: DatabaseSync;
const named = (params: unknown[]) =>
  Object.fromEntries(params.map((v, i) => [`$${i + 1}`, v])) as never;
const connection = {
  select: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(named(params)),
  execute: async (sql: string, params: unknown[] = []) => {
    const { changes } = db.prepare(sql).run(named(params));
    return { rowsAffected: Number(changes) };
  },
};
vi.mock("@/services/db/connection", async (original) => ({
  ...(await original<typeof import("./db/connection")>()),
  getDb: async () => connection,
  selectFirstBy: async (sql: string, params: unknown[] = []) => (await connection.select(sql, params))[0] ?? null,
}));

const provider = { trash: vi.fn(), permanentDelete: vi.fn() };
vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: async () => provider,
}));

let label = "inbox";
let people: string[] = [];
vi.mock("@/router/navigate", () => ({
  getActiveLabel: () => label,
  getSelectedThreadId: () => null,
  navigateToThread: vi.fn(),
  openPeople: () => people,
  navigateToPeople: (entries: string[]) => { people = entries; },
}));

const confirmDialog = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: (...args: unknown[]) => confirmDialog(...args),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

import { MIGRATIONS } from "./db/migrations";
import { getMessagesForThread, getMessagesForThreads } from "./db/messages";
import { getThreadsForAccounts } from "./db/threads";
import { applyFiltersToMessages } from "./filters/filterEngine";
import { useAccountStore } from "@/stores/accountStore";
import { useDeleteScopeStore, type DeletePersonAnswer, type DeleteScopeAnswer } from "@/stores/deleteScopeStore";
import { useThreadStore } from "@/stores/threadStore";
import * as mail from "./deleteMail";
import { commitAll } from "./undo";

const { EMPTIED_SEARCH_MS } = mail;

/** Each delete, with the time to undo it already over. */
const settled = <A extends unknown[]>(run: (...args: A) => Promise<void>) =>
  async (...args: A) => {
    await run(...args);
    await commitAll();
  };
const deleteAllFromSender = settled(mail.deleteAllFromSender);
const deleteConversations = settled(mail.deleteConversations);
const deletePeople = settled(mail.deletePeople);
const deleteOneMessage = settled(mail.deleteOneMessage);

vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));

const HELLO = "hello@matchmii.test";
const ME = "me@example.test";

function thread(id: string, labels: string[], messages: [id: string, from: string, name?: string][]) {
  db.prepare("INSERT INTO threads (id, account_id, subject, snippet, last_message_at, message_count) VALUES (?, 'a', ?, '', 1, ?)")
    .run(id, id, messages.length);
  for (const l of labels) {
    db.prepare("INSERT INTO thread_labels (account_id, thread_id, label_id) VALUES ('a', ?, ?)").run(id, l);
  }
  messages.forEach(([messageId, from, name], i) =>
    db.prepare("INSERT INTO messages (id, account_id, thread_id, from_address, from_name, to_addresses, snippet, date) VALUES (?, 'a', ?, ?, ?, ?, ?, ?)")
      .run(messageId, id, from, name ?? null, from === HELLO ? ME : HELLO, `text ${messageId}`, i + 1));
}

/** Stands in for the dialog, and keeps what it was asked. */
function answerWith(answer: DeleteScopeAnswer | null) {
  const ask = vi.fn().mockResolvedValue(answer);
  useDeleteScopeStore.setState({ ask });
  return ask;
}

const moved = () => provider.trash.mock.calls.flatMap((call) => call[1] as string[]).sort();
const shown = async (id: string) => (await getMessagesForThread("a", id)).map((m) => m.id);

beforeEach(() => {
  db?.close();
  db = new DatabaseSync(":memory:");
  for (const { sql } of MIGRATIONS) db.exec(sql);
  db.exec("PRAGMA foreign_keys = ON");
  db.prepare("INSERT INTO accounts (id, email) VALUES ('a', ?)").run(ME);
  for (const l of ["INBOX", "SENT", "TRASH", "DRAFT"]) {
    db.prepare("INSERT OR IGNORE INTO labels (id, account_id, name, type) VALUES (?, 'a', ?, 'system')").run(l, l);
  }
  vi.clearAllMocks();
  provider.trash.mockResolvedValue(undefined);
  provider.permanentDelete.mockResolvedValue(undefined);
  confirmDialog.mockResolvedValue(true);
  label = "inbox";
  useAccountStore.setState({ accounts: [{ id: "a", email: ME }] as never, activeAccountId: "a" });
  useThreadStore.setState({ searchThreadIds: null, searchQuery: "", searchMatches: new Map() });

  thread("talk", ["INBOX"], [["theirs", HELLO], ["mine", ME], ["colleague", "sam@other.test"]]);
  thread("lookalike", ["INBOX"], [["say", `say${HELLO}`], ["named", "x@other.test", `Via ${HELLO}`]]);
  thread("archived", ["SENT"], [["old", "Hello@MatchMii.test"]]);
});

describe("deleting everything from a sender", () => {
  it("takes exactly that sender's mail and leaves mail to them, replies and lookalikes", async () => {
    label = "all";
    await deleteAllFromSender([HELLO], ["a"]);

    expect(confirmDialog.mock.calls[0]![0]).toContain("all 2 emails");
    expect(moved()).toEqual(["old", "theirs"]);
    expect(await shown("talk")).toEqual(["mine", "colleague"]);
    expect(await shown("lookalike")).toEqual(["say", "named"]);
  });

  it("takes several senders at once and says how much is from each", async () => {
    const SAM = "sam@other.test";
    thread("two", ["INBOX"], [["again", SAM]]);
    await deleteAllFromSender([SAM, HELLO], ["a"]);
    const question = confirmDialog.mock.calls[0]![0] as string;
    expect(question).toContain("all 3 emails from 2 senders in Inbox");
    expect(question).toContain(`\n\n2 from ${SAM}\n1 from ${HELLO}`);
    expect(moved()).toEqual(["again", "colleague", "theirs"]);
    expect(await shown("talk")).toEqual(["mine"]);
    expect(await shown("lookalike")).toEqual(["say", "named"]);
  });

  it("takes only what is in the folder on screen", async () => {
    thread("binned", ["TRASH"], [["gone", HELLO]]);
    await deleteAllFromSender([HELLO], ["a"]);
    expect(confirmDialog.mock.calls[0]![0]).toContain("in Inbox to Trash");
    expect(moved()).toEqual(["theirs"]);

    label = "all";
    await deleteAllFromSender([HELLO], ["a"]);
    expect(moved()).toEqual(["old", "theirs"]);

    await deleteAllFromSender([HELLO], ["a"]);
    expect(confirmDialog).toHaveBeenCalledTimes(2);
  });

  it("deletes for good what the sender has in Trash, and nothing else", async () => {
    thread("binned", ["TRASH"], [["gone", HELLO], ["reply", ME]]);
    label = "trash";
    await deleteAllFromSender([HELLO], ["a"]);
    expect(confirmDialog.mock.calls[0]![0]).toContain("Permanently delete the 1 email");
    expect(provider.permanentDelete.mock.calls).toEqual([["binned", ["gone"]]]);
    expect(provider.trash).not.toHaveBeenCalled();
  });

  describe("from the sender's search", () => {
    const search = (ids: string[]) => useThreadStore.setState({
      searchQuery: `from:${HELLO}`,
      searchThreadIds: new Set(ids),
    });
    const query = () => useThreadStore.getState().searchQuery;
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    it("shows the emptied list, then goes back to the folder", async () => {
      search(["talk"]);
      await deleteAllFromSender([HELLO], ["a"]);
      vi.advanceTimersByTime(200);
      search([]);
      vi.advanceTimersByTime(EMPTIED_SEARCH_MS - 1);
      expect(query()).toBe(`from:${HELLO}`);
      vi.advanceTimersByTime(1);
      expect(query()).toBe("");
      expect(useThreadStore.getState().searchThreadIds).toBeNull();
    });

    it("stays while hits remain, and leaves a newer search alone", async () => {
      search(["talk"]);
      await deleteAllFromSender([HELLO], ["a"]);
      vi.advanceTimersByTime(200);
      search(["talk"]); // the search ran again and still finds something
      vi.advanceTimersByTime(10_000);
      expect(query()).toBe(`from:${HELLO}`);

      thread("more", ["INBOX"], [["again", HELLO]]);
      await deleteAllFromSender([HELLO], ["a"]);
      search([]);
      useThreadStore.setState({ searchQuery: "from:sam", searchThreadIds: new Set() });
      vi.advanceTimersByTime(10_000);
      expect(query()).toBe("from:sam");
    });
  });

  // One of the user's addresses writes to others and also sends them app mail
  describe("an address the user both sends from and receives at", () => {
    beforeEach(() => {
      db.prepare("INSERT INTO send_as_aliases (id, account_id, email) VALUES ('s', 'a', ?)").run(HELLO);
      thread("stephan", ["INBOX", "SENT"], [["his", "stephan@other.test"], ["reply", HELLO]]);
      db.prepare("UPDATE messages SET to_addresses = 'stephan@other.test' WHERE id = 'reply'").run();
      db.prepare("UPDATE messages SET in_sent = 1, sent_by_me = 1 WHERE id = 'reply'").run();
    });

    it("takes what arrived in the inbox, never the user's own replies", async () => {
      await deleteAllFromSender([HELLO], ["a"]);
      expect(moved()).toEqual(["theirs"]);
      expect(await shown("stephan")).toEqual(["his", "reply"]);
    });

    it("takes only the user's replies in Sent", async () => {
      label = "sent";
      await deleteAllFromSender([HELLO], ["a"]);
      expect(moved()).toEqual(["reply"]);
      await deleteAllFromSender(["stephan@other.test"], ["a"]);
      expect(moved()).toEqual(["reply"]);
    });
  });

  it("deletes nothing when the question is declined", async () => {
    confirmDialog.mockResolvedValue(false);
    await deleteAllFromSender([HELLO], ["a"]);
    expect(provider.trash).not.toHaveBeenCalled();
  });

  it("keeps the user's own emails everywhere but in Sent", async () => {
    label = "all";
    await deleteAllFromSender([ME], ["a"]);
    expect(moved()).toEqual([]);
  });

  it("warns that an own address includes sent mail, and keeps drafts", async () => {
    thread("draft", ["DRAFT"], [["unsent", ME]]);
    db.exec("INSERT INTO thread_labels (account_id, thread_id, label_id) VALUES ('a', 'talk', 'SENT')");
    db.exec("UPDATE messages SET sent_by_me = 1 WHERE id = 'mine'");
    label = "sent";
    await deleteAllFromSender([ME], ["a"]);
    expect(confirmDialog.mock.calls[0]![0]).toContain("one of your own addresses");
    expect(moved()).toEqual(["mine"]);
  });
});

describe("deleting a person", () => {
  const SAM = "sam@other.test";
  beforeEach(() => {
    people = [SAM];
    useAccountStore.setState({ accounts: [{ id: "a", email: ME, isActive: true, provider: "gmail_api" }] as never });
    thread("sam", ["INBOX", "SENT"], [["first", SAM], ["answer", ME], ["other", "x@other.test"], ["last", SAM]]);
    thread("filed", ["SENT"], [["older", SAM]]);
    thread("binned", ["TRASH"], [["gone", SAM]]);
    thread("draft", ["INBOX", "SENT", "DRAFT"], [["unsent", ME]]);
    db.prepare("UPDATE messages SET to_addresses = ? WHERE id IN ('answer', 'unsent')").run(SAM);
    db.exec("UPDATE messages SET sent_by_me = 1 WHERE id = 'answer'");
  });
  afterEach(() => { vi.useRealTimers(); });

  const askPerson = (answer: DeletePersonAnswer | null) => {
    const ask = vi.fn().mockResolvedValue(answer);
    useDeleteScopeStore.setState({ askPerson: ask });
    return ask;
  };

  it("takes their emails in the folder on screen and keeps the user's replies", async () => {
    const ask = askPerson("withReplies");
    await deletePeople([SAM]);
    expect(ask).not.toHaveBeenCalled();
    expect(confirmDialog.mock.calls[0]![0]).toContain(`all 3 emails from ${SAM} in Inbox`);
    expect(moved()).toEqual(["colleague", "first", "last"]);
    expect(await shown("filed")).toEqual(["older"]);
    expect(await shown("sam")).toEqual(["answer", "other"]);
  });

  it("asks about the replies with ⌥, every time, and never takes a draft", async () => {
    const ask = askPerson(null);
    await deletePeople([SAM], { offerReplies: true });
    expect(ask).toHaveBeenCalledWith({ person: SAM, folder: "Inbox", theirs: 3, replies: 1 });
    expect(moved()).toEqual([]);

    askPerson("theirs");
    await deletePeople([SAM], { offerReplies: true });
    expect(moved()).toEqual(["colleague", "first", "last"]);

    askPerson("withReplies");
    await deletePeople([SAM], { offerReplies: true });
    expect(moved()).toEqual(["answer", "colleague", "first", "last"]);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(await shown("sam")).toEqual(["other"]);
  });

  it("does not count what the user sent to others from an address they share", async () => {
    db.prepare("INSERT INTO send_as_aliases (id, account_id, email) VALUES ('s', 'a', ?)").run(HELLO);
    thread("elsewhere", ["INBOX", "SENT"], [["toSam", HELLO]]);
    db.prepare("UPDATE messages SET sent_by_me = 1, to_addresses = ? WHERE id = 'toSam'").run(SAM);
    db.exec("UPDATE messages SET sent_by_me = 0 WHERE id IN ('theirs', 'old')");
    db.exec("UPDATE messages SET sent_by_me = 1 WHERE id = 'mine'");
    label = "all";
    const ask = askPerson("withReplies");
    await deletePeople([HELLO], { offerReplies: true });
    expect(ask).toHaveBeenCalledWith({ person: HELLO, folder: "All mail", theirs: 2, replies: 1 });
    expect(moved()).toEqual(["mine", "old", "theirs"]);
  });

  it("takes nothing from a folder that has none of their mail, or that the view leaves out", async () => {
    for (label of ["sent", "trash", "spam", "starred"]) await deletePeople([SAM]);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(moved()).toEqual([]);
  });

  it("stays in one mailbox under a user label, whose id names another label elsewhere", async () => {
    db.exec("INSERT INTO accounts (id, email) VALUES ('b', 'b@example.test')");
    db.exec("INSERT INTO labels (id, account_id, name, type) VALUES ('Label_1', 'a', 'Work', 'user'), ('Label_1', 'b', 'Home', 'user')");
    db.exec("INSERT INTO threads (id, account_id, message_count) VALUES ('home', 'b', 1)");
    db.exec("INSERT INTO thread_labels (account_id, thread_id, label_id) VALUES ('a', 'filed', 'Label_1'), ('b', 'home', 'Label_1')");
    db.prepare("INSERT INTO messages (id, account_id, thread_id, from_address, date) VALUES ('private', 'b', 'home', ?, 1)").run(SAM);
    useAccountStore.setState({ unifiedInbox: true, accounts: ["a", "b"].map((id) =>
      ({ id, email: id === "a" ? ME : "b@example.test", isActive: true, provider: "gmail_api" })) as never });
    label = "Label_1";
    await deletePeople([SAM]);
    await deleteAllFromSender([SAM], ["a", "b"]);
    expect(moved()).toEqual(["older"]);
    useAccountStore.setState({ unifiedInbox: false });
  });

  it("does nothing when only replies are left or the question is declined", async () => {
    confirmDialog.mockResolvedValueOnce(false);
    await deletePeople([SAM]);
    expect(moved()).toEqual([]);
    await deletePeople([SAM]);
    provider.trash.mockClear();
    await deletePeople([SAM]);
    expect(moved()).toEqual([]);
    expect(await shown("sam")).toContain("answer");
  });

  it("closes the view a moment later, unless it shows somebody else by then", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await deletePeople([SAM]);
    expect(people).toEqual([SAM]);
    vi.advanceTimersByTime(EMPTIED_SEARCH_MS);
    expect(people).toEqual([]);

    people = ["x@other.test"];
    await deletePeople(people);
    people = ["y@other.test"];
    vi.advanceTimersByTime(EMPTIED_SEARCH_MS);
    expect(people).toEqual(["y@other.test"]);
  });
});

describe("deleting rows", () => {
  it.each(["conversations", "all"])("leaves the user's newer reply alone in %s", async (view) => {
    label = view;
    thread("replied", ["INBOX", "SENT"], [["question", "sam@other.test"], ["reply", ME]]);
    answerWith({ scope: "newest", remember: false });
    await deleteConversations([{ accountId: "a", threadId: "replied" }]);
    expect(moved()).toEqual(["question"]);
  });

  it("takes only the sender's mail from a list filtered by sender", async () => {
    useThreadStore.setState({
      searchQuery: `from:${HELLO}`,
      searchThreadIds: new Set(["talk"]),
      searchMatches: new Map([["talk", { messageIds: new Set(["theirs"]) }]]) as never,
    });
    await deleteConversations([{ accountId: "a", threadId: "talk" }]);
    expect(moved()).toEqual(["theirs"]);
    expect(await shown("talk")).toEqual(["mine", "colleague"]);
  });

  const talk = [{ accountId: "a", threadId: "talk" }];

  it("asks on the first delete and takes only the newest email", async () => {
    const ask = answerWith({ scope: "newest", remember: false });
    await deleteConversations(talk);
    expect(ask).toHaveBeenCalledWith({ conversations: 1, emails: 3, sender: "sam@other.test" });
    expect(moved()).toEqual(["colleague"]);
    expect(await shown("talk")).toEqual(["theirs", "mine"]);

    // In the inbox the row now shows their mail, not the user's later reply
    await deleteConversations(talk);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(moved()).toEqual(["colleague", "theirs"]);
  });

  it("does not ask again once the choice is remembered", async () => {
    const ask = answerWith({ scope: "newest", remember: true });
    await deleteConversations(talk);
    await deleteConversations(talk);
    expect(ask).toHaveBeenCalledOnce();
    expect(moved()).toEqual(["colleague", "theirs"]);
  });

  it("takes everything when the remembered choice is the conversation", async () => {
    answerWith({ scope: "conversation", remember: true });
    await deleteConversations(talk);
    expect(moved()).toEqual(["colleague", "mine", "theirs"]);
  });

  it("deletes nothing when the question is closed", async () => {
    answerWith(null);
    await deleteConversations(talk);
    expect(provider.trash).not.toHaveBeenCalled();
  });

  it("does not ask about a conversation of one email", async () => {
    const ask = answerWith(null);
    await deleteConversations([{ accountId: "a", threadId: "archived" }]);
    expect(ask).not.toHaveBeenCalled();
    expect(moved()).toEqual(["old"]);
  });

  it("takes the whole conversation with ⌥ held, without asking", async () => {
    const ask = answerWith(null);
    await deleteConversations(talk, { whole: true });
    expect(ask).not.toHaveBeenCalled();
    expect(moved()).toEqual(["colleague", "mine", "theirs"]);
    expect((await getThreadsForAccounts(["a"], "INBOX", 50, 0, [ME])).map((t) => t.id)).toEqual(["lookalike"]);
  });
});

describe("deleting one email", () => {
  it("takes only that email; Trash lists it, the conversation stays", async () => {
    await deleteOneMessage("a", "talk", "colleague");
    expect(moved()).toEqual(["colleague"]);
    expect(await shown("talk")).toEqual(["theirs", "mine"]);

    const [row] = await getThreadsForAccounts(["a"], "TRASH", 50, 0, [ME]);
    expect(row).toMatchObject({ id: "talk", trashed_snippet: "text colleague", message_count: 2 });
    expect((await getMessagesForThreads("a", ["talk"], { trash: true })).map((m) => m.id)).toEqual(["colleague"]);
  });

  it("emptying it from Trash keeps the rest of the conversation", async () => {
    await deleteOneMessage("a", "talk", "colleague");
    label = "trash";
    await deleteConversations([{ accountId: "a", threadId: "talk" }]);
    expect(provider.permanentDelete).toHaveBeenCalledWith("talk", ["colleague"]);
    expect(await shown("talk")).toEqual(["theirs", "mine"]);
  });
});

it("a mail rule that deletes takes only the mail it matched", async () => {
  db.prepare("INSERT INTO filter_rules (id, account_id, name, is_enabled, criteria_json, actions_json) VALUES ('f', 'a', 'f', 1, ?, ?)")
    .run(JSON.stringify({ from: "sam@other.test" }), JSON.stringify({ trash: true }));
  await applyFiltersToMessages("a", [{ id: "colleague", threadId: "talk", fromAddress: "sam@other.test" }] as never);
  expect(moved()).toEqual(["colleague"]);
  expect(await shown("talk")).toEqual(["theirs", "mine"]);
});
