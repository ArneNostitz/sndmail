import { describe, it, expect } from "vitest";
import { correspondence, isSameConversation, normalizeSubject, type PeopleMail } from "./threadLinker";

describe("normalizeSubject", () => {
  it("joins the two subjects Gmail split", () => {
    // Verbatim from the mailbox: Outlook's AW: stacked on Apple Mail's Re:,
    // which left a stray colon behind
    expect(normalizeSubject("AW: : AI:AT Coworking - Feedback Session #1"))
      .toBe(normalizeSubject("AI:AT Coworking - Feedback Session #1"));
    expect(normalizeSubject("Re: : AI:AT Coworking - Feedback Session #1"))
      .toBe("ai:at coworking - feedback session #1");
  });

  it("strips stacked prefixes in several languages", () => {
    for (const subject of [
      "Re: Fwd: WG: Quarterly numbers",
      "AW: Antw: Quarterly numbers",
      "FW: Re: Quarterly numbers",
    ]) {
      expect(normalizeSubject(subject)).toBe("quarterly numbers");
    }
  });

  it("keeps a colon that belongs to the subject itself", () => {
    expect(normalizeSubject("AI:AT Coworking")).toBe("ai:at coworking");
  });

  it("collapses whitespace and case", () => {
    expect(normalizeSubject("  Re:   Two   Words ")).toBe("two words");
  });

  it("handles a missing subject", () => {
    expect(normalizeSubject(null)).toBe("");
  });

  it("does not mistake a word starting with re for a prefix", () => {
    expect(normalizeSubject("Rechnung 2026")).toBe("rechnung 2026");
  });
});

describe("isSameConversation", () => {
  const own = new Set(["me@x.com", "me@home.com"]);
  const DAY = 86_400_000;
  type Mail = [from: string, to: string, cc?: string, over?: Partial<PeopleMail>];
  const people = (mails: Mail[], day = 0) => correspondence(mails.map(([from, to, cc = "", over]) => ({
    from_address: from, to_addresses: to, cc_addresses: cc, date: day * DAY, mine: Number(from === "me@x.com"), ...over,
  })), own);

  it.each<[string, Mail[], Mail[]]>([
    ["somebody in Cc answers on their own", [["ann@y.at", "me@x.com", "ben@y.at"]], [["ben@y.at", "ann@y.at, me@x.com"]]],
    ["the user's mail and its answer", [["me@x.com", "Ann <ANN@y.at>"]], [["ann@y.at", "me@x.com"]]],
    ["the user is only copied in", [["ann@y.at", "ben@y.at", "me@x.com"]], [["ben@y.at", "ann@y.at", "me@x.com"]]],
    ["one mail sent to a group twice", [["ann@y.at", "me@x.com, ben@y.at, cleo@y.at"]], [["ann@y.at", "ben@y.at", "me@x.com, cleo@y.at"]]],
    ["a group that lost one of its people",
      [["ann@y.at", "me@x.com, ben@y.at, cleo@y.at, dan@y.at"]], [["ann@y.at", "me@x.com, ben@y.at, cleo@y.at"]]],
    ["the user writes to the same person twice, answered once",
      [["me@x.com", "ann@y.at"], ["ann.private@z.at", "me@x.com"]], [["me@x.com", "ann@y.at"]]],
    ["an answer to mail from another of the user's accounts",
      [["me@home.com", "ann@y.at", "me@x.com", { mine: 0 }]], [["ann@y.at", "me@home.com, me@x.com"]]],
    ["two exchanges with the same person",
      [["ann@y.at", "me@x.com"], ["me@x.com", "ann@y.at"]], [["ann@y.at", "me@x.com"], ["me@x.com", "ann@y.at"]]],
  ])("joins: %s", (_name, a, b) => {
    expect(isSameConversation(people(a), people(b))).toBe(true);
    expect(isSameConversation(people(b), people(a))).toBe(true);
  });

  const login: Mail = ["me@x.com", "me@x.com", "", { mine: 0 }];
  it.each<[string, Mail[], Mail[]]>([
    ["a notification that repeats itself", [["shop@y.at", "me@x.com"]], [["shop@y.at", "me@x.com"]]],
    ["login mails sent in the user's name", [login], [login]],
    ["mail an app sends to others in the user's name",
      [["me@x.com", "ann@y.at", "", { mine: 0 }]], [["me@x.com", "ann@y.at", "", { mine: 0 }]]],
    ["server alerts sent through the user's mailbox to one address",
      [["me@x.com", "alerts@y.at"]], [["me@x.com", "alerts@y.at"]]],
    ["mail between two of the user's accounts",
      [["me@x.com", "me@home.com"], ["me@home.com", "me@x.com"]], [["me@x.com", "me@home.com"]]],
    ["a newsletter that names itself as recipient", [["news@y.at", "news@y.at"]], [["news@y.at", "news@y.at"]]],
    ["automatic addresses in Cc",
      [["notifications@github.com", "repo@noreply.github.com", "no-reply@github.com, me@x.com"]],
      [["notifications@github.com", "repo@noreply.github.com", "no-reply@github.com, me@x.com"]]],
    ["the same words to other people", [["me@x.com", "ann@y.at"]], [["me@x.com", "ben@z.at"]]],
    ["two groups that share a few people",
      [["ann@y.at", "me@x.com, ben@y.at, cleo@y.at, dan@y.at"]], [["ann@y.at", "me@x.com, ben@y.at, eve@y.at, finn@y.at"]]],
  ])("keeps apart: %s", (_name, a, b) => {
    expect(isSameConversation(people(a), people(b))).toBe(false);
  });

  it("measures the month between the two, not between their last mails", () => {
    const a: Mail[] = [["ann@y.at", "me@x.com"]];
    const b: Mail[] = [["me@x.com", "ann@y.at"]];
    expect(isSameConversation(people(a, 0), people(b, 29))).toBe(true);
    expect(isSameConversation(people(a, 0), people(b, 45))).toBe(false);
    const long = { ...people(a, 0), last: 90 * DAY };
    expect(isSameConversation(long, people(b, 45))).toBe(true);
  });
});
