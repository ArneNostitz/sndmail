import { matchesPeopleScope, messageInPeopleScope, parsePeopleEntry, parsePeopleScope } from "./peopleScope";

const own = new Set(["me@home.org", "arne@acme.com"]);
const mail = (from: string, to: string, cc: string | null = null) => ({
  from_address: from, to_addresses: to, cc_addresses: cc,
});

describe("peopleScope", () => {
  it("reads addresses and hosts, with or without a leading @", () => {
    expect(parsePeopleEntry(" Sam@Acme.com ")).toBe("sam@acme.com");
    expect(parsePeopleEntry("@acme.com")).toBe("acme.com");
    expect(parsePeopleEntry("acme")).toBeNull();
    expect(parsePeopleEntry("sam smith")).toBeNull();
  });

  it("drops junk and repeats from the search param", () => {
    expect(parsePeopleScope("sam@acme.com,,nope,SAM@acme.com,beta.io")).toEqual(["sam@acme.com", "beta.io"]);
    expect(parsePeopleScope(undefined)).toEqual([]);
  });

  it("covers subdomains of a host but not lookalikes", () => {
    expect(matchesPeopleScope("a@acme.com", ["acme.com"])).toBe(true);
    expect(matchesPeopleScope("a@mail.acme.com", ["acme.com"])).toBe(true);
    expect(matchesPeopleScope("a@notacme.com", ["acme.com"])).toBe(false);
    expect(matchesPeopleScope("a@acme.com.au", ["acme.com"])).toBe(false);
  });

  it("matches any entry, not all of them", () => {
    expect(matchesPeopleScope("x@beta.io", ["sam@acme.com", "beta.io"])).toBe(true);
  });

  it("takes the user's mail to them, in To or Cc, but not a third party's", () => {
    expect(messageInPeopleScope(mail("me@home.org", '"Sam, S" <sam@acme.com>'), ["sam@acme.com"], own)).toBe(true);
    expect(messageInPeopleScope(mail("me@home.org", "bob@x.com", "sam@acme.com"), ["sam@acme.com"], own)).toBe(true);
    expect(messageInPeopleScope(mail("me@home.org", "notsam@acme.com"), ["sam@acme.com"], own)).toBe(false);
    expect(messageInPeopleScope(mail("bob@x.com", "sam@acme.com, me@home.org"), ["sam@acme.com"], own)).toBe(false);
  });
});
