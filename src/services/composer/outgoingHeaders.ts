import { selectFirstBy } from "@/services/db/connection";
import { getAliasesForAccount, type DbSendAsAlias } from "@/services/db/sendAsAliases";
import type { ComposerMode } from "@/stores/composerStore";
import { normalizeEmail } from "@/utils/emailUtils";

/** Stored ids come with or without angle brackets, one or several. */
function messageIds(value: string | null): string[] {
  if (!value) return [];
  const bracketed = value.match(/<[^<>\s]+>/g);
  if (bracketed) return bracketed;
  return value
    .split(/[\s,<>]+/)
    .filter(Boolean)
    .map((id) => `<${id}>`);
}

/**
 * The headers that make a reply thread in other people's mail clients.
 *
 * @param messageId sndMail's own id of the message being answered
 */
export async function resolveReplyHeaders(
  accountId: string,
  mode: ComposerMode,
  messageId: string | null,
): Promise<{ inReplyTo?: string; references?: string }> {
  if (mode === "forward" || !messageId) return {};
  const original = await selectFirstBy<{
    message_id_header: string | null;
    references_header: string | null;
  }>(
    "SELECT message_id_header, references_header FROM messages WHERE account_id = $1 AND id = $2",
    [accountId, messageId],
  );
  const id = messageIds(original?.message_id_header ?? null)[0];
  if (!id) return {};
  const references = new Set([...messageIds(original?.references_header ?? null), id]);
  return { inReplyTo: id, references: [...references].join(" ") };
}

/** The display name to send with `fromEmail`: the alias's own, else the account's. */
export async function resolveSenderName(
  accountId: string,
  fromEmail: string,
  account: { email: string; displayName: string | null },
): Promise<string | undefined> {
  const address = normalizeEmail(fromEmail);
  let alias: DbSendAsAlias | undefined;
  try {
    alias = (await getAliasesForAccount(accountId)).find((a) => normalizeEmail(a.email) === address);
  } catch (err) {
    // A missing name is no reason to hold the mail back
    console.warn("Could not read send-as aliases:", err);
  }
  if (alias?.display_name) return alias.display_name;
  // The account's name belongs to its own address, not to a role alias
  const own = address === normalizeEmail(account.email) || alias?.is_primary === 1;
  return own ? (account.displayName ?? undefined) : undefined;
}
