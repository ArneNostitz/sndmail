import { isSentByMe, type SentByMeMessage } from "@/services/accounts/sentByMe";
import { extractEmailAddresses } from "./emailUtils";

/**
 * Whose mail a people thread collects: any mix of full addresses
 * (`sam@acme.com`) and hosts (`acme.com`). Entries are alternatives — a
 * message belongs when it matches any one of them.
 */
export type PeopleScope = string[];

/** Mail hosts anyone can sign up to: sharing one says nothing about two people. */
export const PUBLIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com",
  "live.com", "yahoo.com", "yahoo.co.uk", "aol.com", "icloud.com",
  "me.com", "mac.com", "protonmail.com", "proton.me", "mail.com",
  "zoho.com", "yandex.com", "gmx.com", "gmx.net",
]);

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const ADDRESS = /^[^\s@,]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** One typed or linked entry, normalised; null when it is neither an address nor a host. */
export function parsePeopleEntry(input: string): string | null {
  const value = input.trim().toLowerCase().replace(/^@/, "");
  return ADDRESS.test(value) || HOST.test(value) ? value : null;
}

/** The `people` search param (comma separated) as a scope, junk and repeats dropped. */
export function parsePeopleScope(param: string | null | undefined): PeopleScope {
  const entries = (param ?? "").split(",").map(parsePeopleEntry);
  return [...new Set(entries.filter((e): e is string => e !== null))];
}

export function hostOf(address: string): string | null {
  const at = address.lastIndexOf("@");
  return at === -1 ? null : address.slice(at + 1).toLowerCase() || null;
}

export function isHostEntry(entry: string): boolean {
  return !entry.includes("@");
}

/** How an entry reads on screen: hosts carry the @ that addresses already have. */
export function peopleEntryLabel(entry: string): string {
  return isHostEntry(entry) ? `@${entry}` : entry;
}

/** A host covers its subdomains too: `github.com` takes in `noreply.github.com`. */
export function matchesPeopleScope(address: string | null | undefined, scope: PeopleScope): boolean {
  const value = address?.trim().toLowerCase();
  if (!value) return false;
  const host = hostOf(value);
  return scope.some((entry) =>
    isHostEntry(entry) ? host === entry || !!host?.endsWith(`.${entry}`) : value === entry,
  );
}

/**
 * Whether a message belongs in the thread: they sent it, or the user sent it
 * to them. A third party who merely copied both does not count.
 */
export function messageInPeopleScope(
  message: SentByMeMessage & { to_addresses: string | null; cc_addresses: string | null },
  scope: PeopleScope,
  ownAddresses: Set<string>,
): boolean {
  if (matchesPeopleScope(message.from_address, scope)) return true;
  if (!isSentByMe(message, ownAddresses)) return false;
  return [
    ...extractEmailAddresses(message.to_addresses),
    ...extractEmailAddresses(message.cc_addresses),
  ].some((address) => matchesPeopleScope(address, scope));
}
