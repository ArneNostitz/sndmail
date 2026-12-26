import type { SearchScope } from "./searchQueryBuilder";
import { parseSearchQuery } from "./searchParser";
import { resolveQueryTokens } from "./smartFolderQuery";

const FOLDER_LABEL_IDS: Record<string, string[]> = {
  inbox: ["INBOX"],
  conversations: ["INBOX", "SENT"],
  sent: ["SENT"],
  drafts: ["DRAFT"],
  spam: ["SPAM"],
  trash: ["TRASH"],
  starred: ["STARRED"],
  snoozed: ["SNOOZED"],
  all: [],
  everywhere: [],
};

/**
 * What a search in one sidebar folder covers. The sender delete uses it too,
 * so it takes exactly the mail the sender search shows.
 */
export function folderScope(
  folder: string,
  smartFolder?: { query: string } | null,
): Required<Pick<SearchScope, "labelIds" | "excludeSpamTrash">> & Pick<SearchScope, "savedQuery" | "direction"> {
  return {
    labelIds: FOLDER_LABEL_IDS[folder] ?? (folder.startsWith("smart-folder:") ? [] : [folder]),
    excludeSpamTrash: folder !== "everywhere" && folder !== "spam" && folder !== "trash",
    ...(folder === "inbox" ? { direction: "received" } : folder === "sent" ? { direction: "sent" } : {}),
    ...(smartFolder ? { savedQuery: parseSearchQuery(resolveQueryTokens(smartFolder.query)) } : {}),
  };
}

/**
 * The mailboxes whose mail a folder lists. User labels and smart folders belong
 * to the sidebar's mailbox: elsewhere the same label id names another label.
 */
export function folderAccounts(folder: string, listed: string[], activeAccountId: string | null): string[] {
  return FOLDER_LABEL_IDS[folder] === undefined && activeAccountId ? [activeAccountId] : listed;
}

/** The name a person knows the folder by. */
export function folderName(
  folder: string,
  labels: { id: string; name: string }[],
  smartFolder?: { name: string } | null,
): string {
  return smartFolder?.name
    ?? labels.find((l) => l.id === folder)?.name
    ?? (folder === "all" ? "All mail" : folder.charAt(0).toUpperCase() + folder.slice(1));
}
