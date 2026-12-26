import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/db/connection", () => ({ selectFirstBy: vi.fn() }));
vi.mock("@/services/db/sendAsAliases", () => ({ getAliasesForAccount: vi.fn(async () => []) }));

import { selectFirstBy } from "@/services/db/connection";
import { getAliasesForAccount, type DbSendAsAlias } from "@/services/db/sendAsAliases";
import { resolveReplyHeaders, resolveSenderName } from "./outgoingHeaders";

const original = (message_id_header: string | null, references_header: string | null) =>
  vi.mocked(selectFirstBy).mockResolvedValueOnce({ message_id_header, references_header });

describe("resolveReplyHeaders", () => {
  beforeEach(() => vi.clearAllMocks());

  it("brackets ids once, however they were stored", async () => {
    original("<b@x>", "a@x b@x");
    expect(await resolveReplyHeaders("acct", "reply", "m1")).toEqual({
      inReplyTo: "<b@x>",
      references: "<a@x> <b@x>",
    });
    original("c@x", "<a@x>\r\n <b@x>");
    expect(await resolveReplyHeaders("acct", "replyAll", "m1")).toEqual({
      inReplyTo: "<c@x>",
      references: "<a@x> <b@x> <c@x>",
    });
  });

  it("claims nothing for a forward, or when the original has no Message-ID", async () => {
    expect(await resolveReplyHeaders("acct", "forward", "m1")).toEqual({});
    expect(selectFirstBy).not.toHaveBeenCalled();
    original(null, "<a@x>");
    expect(await resolveReplyHeaders("acct", "reply", "m1")).toEqual({});
  });
});

describe("resolveSenderName", () => {
  const account = { email: "me@example.com", displayName: "Me" };

  it("prefers the alias's name, and lends the account's to its own address only", async () => {
    vi.mocked(getAliasesForAccount).mockResolvedValue([
      { email: "sales@example.com", display_name: "Sales", is_primary: 0 },
      { email: "bare@example.com", display_name: null, is_primary: 0 },
    ] as DbSendAsAlias[]);
    expect(await resolveSenderName("acct", "Sales@example.com", account)).toBe("Sales");
    expect(await resolveSenderName("acct", "me@example.com", account)).toBe("Me");
    expect(await resolveSenderName("acct", "bare@example.com", account)).toBeUndefined();
  });
});
