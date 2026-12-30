import type { EmailProvider, EmailFolder, SyncResult } from "./types";
import type { GmailClient } from "../gmail/client";
import { parseGmailMessage, type ParsedMessage } from "../gmail/messageParser";

/** Map Gmail system label IDs to IMAP special-use flags */
const GMAIL_SPECIAL_USE: Record<string, string | null> = {
  INBOX: null,
  SENT: "\\Sent",
  TRASH: "\\Trash",
  DRAFT: "\\Drafts",
  SPAM: "\\Junk",
  STARRED: null,
  IMPORTANT: null,
  CATEGORY_PERSONAL: null,
  CATEGORY_SOCIAL: null,
  CATEGORY_PROMOTIONS: null,
  CATEGORY_UPDATES: null,
  CATEGORY_FORUMS: null,
  UNREAD: null,
  CHAT: null,
};

/**
 * EmailProvider adapter that wraps the existing GmailClient.
 * All operations delegate directly to the GmailClient methods.
 */
export class GmailApiProvider implements EmailProvider {
  readonly accountId: string;
  readonly type = "gmail_api" as const;
  private client: GmailClient;

  constructor(accountId: string, client: GmailClient) {
    this.accountId = accountId;
    this.client = client;
  }

  async listFolders(): Promise<EmailFolder[]> {
    const resp = await this.client.listLabels();
    return resp.labels.map((label) => ({
      id: label.id,
      name: label.name,
      path: label.name,
      type: label.type === "system" ? "system" : "user",
      specialUse:
        label.type === "system"
          ? (GMAIL_SPECIAL_USE[label.id] ?? null)
          : null,
      delimiter: "/",
      messageCount: label.messagesTotal ?? 0,
      unreadCount: label.messagesUnread ?? 0,
    }));
  }

  async createFolder(name: string, _parentPath?: string): Promise<EmailFolder> {
    const fullName = _parentPath ? `${_parentPath}/${name}` : name;
    const label = await this.client.createLabel(fullName);
    return {
      id: label.id,
      name: label.name,
      path: label.name,
      type: "user",
      specialUse: null,
      delimiter: "/",
      messageCount: 0,
      unreadCount: 0,
    };
  }

  async deleteFolder(path: string): Promise<void> {
    // In Gmail, path is the label ID for deletion
    await this.client.deleteLabel(path);
  }

  async renameFolder(path: string, newName: string): Promise<void> {
    await this.client.updateLabel(path, { name: newName });
  }

  async initialSync(
    _daysBack: number,
    _onProgress?: (phase: string, current: number, total: number) => void,
  ): Promise<SyncResult> {
    // Initial sync is handled by the existing sync.ts module.
    // This is a thin wrapper that returns the interface-compatible result.
    // Full integration will wire this up to the existing initialSync function.
    const profile = await this.client.getProfile();
    return {
      messages: [],
      latestSyncToken: profile.historyId,
    };
  }

  async deltaSync(syncToken: string): Promise<SyncResult> {
    // Delta sync is handled by the existing sync.ts module.
    // This is a thin wrapper that returns the interface-compatible result.
    const allMessages: ParsedMessage[] = [];
    let pageToken: string | undefined;
    let latestHistoryId = syncToken;

    do {
      const resp = await this.client.getHistory(
        syncToken,
        ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
        pageToken,
      );
      latestHistoryId = resp.historyId;

      if (resp.history) {
        for (const item of resp.history) {
          if (item.messagesAdded) {
            for (const added of item.messagesAdded) {
              const full = await this.client.getMessage(added.message.id);
              allMessages.push(parseGmailMessage(full));
            }
          }
        }
      }

      pageToken = resp.nextPageToken;
    } while (pageToken);

    return {
      messages: allMessages,
      latestSyncToken: latestHistoryId,
    };
  }

  async fetchMessage(messageId: string): Promise<ParsedMessage> {
    const msg = await this.client.getMessage(messageId);
    const parsed = parseGmailMessage(msg);

    // Gmail may return text body parts through attachmentId rather than inline
    // body.data. Resolve those parts when a caller explicitly fetches a full
    // message (for example, to repair a body that was missed during sync).
    if (!parsed.bodyHtml || !parsed.bodyText) {
      const bodyParts = findBodyAttachmentParts(msg.payload);
      for (const part of bodyParts) {
        if (!part.body.attachmentId) continue;
        if (part.mimeType === "text/html" && parsed.bodyHtml) continue;
        if (part.mimeType === "text/plain" && parsed.bodyText) continue;
        const attachment = await this.client.getAttachment(messageId, part.body.attachmentId);
        const content = decodeBase64Url(attachment.data, getPartCharset(part));
        if (!content) continue;
        if (part.mimeType === "text/html") parsed.bodyHtml = content;
        else if (part.mimeType === "text/plain") parsed.bodyText = content;
      }
    }

    return parsed;
  }

  async fetchAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<{ data: string; size: number }> {
    const resp = await this.client.getAttachment(messageId, attachmentId);
    return { data: resp.data, size: resp.size };
  }

  async fetchRawMessage(messageId: string): Promise<string> {
    // Gmail API with format=raw returns a { raw: string } field (base64url-encoded RFC822)
    const resp = await this.client.getMessage(messageId, "raw") as unknown as { raw: string };
    const base64 = resp.raw.replace(/-/g, "+").replace(/_/g, "/");
    return atob(base64);
  }

  async archive(threadId: string, _messageIds: string[]): Promise<void> {
    await this.client.modifyThread(threadId, undefined, ["INBOX"]);
  }

  /** Exactly the named messages. Other mail in the conversation stays put. */
  async trash(_threadId: string, messageIds: string[]): Promise<void> {
    await this.client.modifyMessages(messageIds, ["TRASH"], ["INBOX"]);
  }

  /**
   * Nothing brings these back, so Gmail itself has the last word on what is in
   * Trash: the local copy may be behind.
   */
  async permanentDelete(threadId: string, messageIds: string[]): Promise<void> {
    const wanted = new Set(messageIds);
    const thread = await this.client.getThread(threadId, "minimal");
    const trashed = (thread.messages ?? [])
      .filter((m) => wanted.has(m.id) && m.labelIds?.includes("TRASH"))
      .map((m) => m.id);
    await this.client.deleteMessages(trashed);
  }

  async markRead(
    threadId: string,
    _messageIds: string[],
    read: boolean,
  ): Promise<void> {
    await this.client.modifyThread(
      threadId,
      read ? undefined : ["UNREAD"],
      read ? ["UNREAD"] : undefined,
    );
  }

  async star(
    threadId: string,
    _messageIds: string[],
    starred: boolean,
  ): Promise<void> {
    await this.client.modifyThread(
      threadId,
      starred ? ["STARRED"] : undefined,
      starred ? undefined : ["STARRED"],
    );
  }

  async spam(
    threadId: string,
    _messageIds: string[],
    isSpam: boolean,
  ): Promise<void> {
    await this.client.modifyThread(
      threadId,
      isSpam ? ["SPAM"] : ["INBOX"],
      isSpam ? ["INBOX"] : ["SPAM"],
    );
  }

  async moveToFolder(
    threadId: string,
    _messageIds: string[],
    folderPath: string,
  ): Promise<void> {
    await this.client.modifyThread(threadId, [folderPath], undefined);
  }

  async addLabel(threadId: string, labelId: string): Promise<void> {
    await this.client.modifyThread(threadId, [labelId], undefined);
  }

  async removeLabel(threadId: string, labelId: string): Promise<void> {
    await this.client.modifyThread(threadId, undefined, [labelId]);
  }

  async sendMessage(
    rawBase64Url: string,
    threadId?: string,
  ): Promise<{ id: string; storedLocally?: boolean }> {
    const resp = await this.client.sendMessage(rawBase64Url, threadId);
    return { id: resp.id, storedLocally: false };
  }

  async createDraft(
    rawBase64Url: string,
    threadId?: string,
  ): Promise<{ draftId: string }> {
    const resp = await this.client.createDraft(rawBase64Url, threadId);
    return { draftId: resp.id };
  }

  async updateDraft(
    draftId: string,
    rawBase64Url: string,
    threadId?: string,
  ): Promise<{ draftId: string }> {
    const resp = await this.client.updateDraft(
      draftId,
      rawBase64Url,
      threadId,
    );
    return { draftId: resp.id };
  }

  async deleteDraft(draftId: string): Promise<void> {
    await this.client.deleteDraft(draftId);
  }

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const profile = await this.client.getProfile();
      return {
        success: true,
        message: `Connected as ${profile.emailAddress}`,
      };
    } catch (err) {
      return {
        success: false,
        message:
          err instanceof Error ? err.message : "Unknown connection error",
      };
    }
  }

  async getProfile(): Promise<{ email: string; name?: string }> {
    const profile = await this.client.getProfile();
    return { email: profile.emailAddress };
  }
}

function findBodyAttachmentParts(part: import("../gmail/client").GmailMessagePart) {
  const found: import("../gmail/client").GmailMessagePart[] = [];
  if ((part.mimeType === "text/html" || part.mimeType === "text/plain") && !part.filename && part.body.attachmentId) {
    found.push(part);
  }
  for (const child of part.parts ?? []) found.push(...findBodyAttachmentParts(child));
  return found;
}

function getPartCharset(part: import("../gmail/client").GmailMessagePart): string | undefined {
  const contentType = part.headers?.find((header) => header.name.toLowerCase() === "content-type")?.value;
  return contentType?.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1];
}

function decodeBase64Url(data: string, charset?: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (charset) {
    try { return new TextDecoder(charset).decode(bytes); } catch { /* use UTF-8 below */ }
  }
  return new TextDecoder("utf-8").decode(bytes);
}
