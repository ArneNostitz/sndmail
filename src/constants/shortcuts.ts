/** Shortcut ID -> its key bindings, the one to show first. */
export type KeyMap = Record<string, string[]>;

export interface ShortcutItem {
  id: string;
  keys: string[]; // default key bindings, the one to show first
  desc: string;
}

export interface ShortcutCategory {
  category: string;
  items: ShortcutItem[];
}

export const SHORTCUTS: ShortcutCategory[] = [
  { category: "Navigation", items: [
    { id: "nav.next", keys: ["j"], desc: "Next thread" },
    { id: "nav.prev", keys: ["k"], desc: "Previous thread" },
    { id: "nav.open", keys: ["o"], desc: "Open thread" },
    { id: "nav.msgNext", keys: ["ArrowDown"], desc: "Next message, or next thread in the list" },
    { id: "nav.msgPrev", keys: ["ArrowUp"], desc: "Previous message, or previous thread in the list" },
    { id: "nav.goInbox", keys: ["g then i"], desc: "Go to Inbox" },
    { id: "nav.goStarred", keys: ["g then s"], desc: "Go to Starred" },
    { id: "nav.goSent", keys: ["g then t"], desc: "Go to Sent" },
    { id: "nav.goDrafts", keys: ["g then d"], desc: "Go to Drafts" },
    { id: "nav.goPrimary", keys: ["g then p"], desc: "Go to Primary" },
    { id: "nav.goUpdates", keys: ["g then u"], desc: "Go to Updates" },
    { id: "nav.goPromotions", keys: ["g then o"], desc: "Go to Promotions" },
    { id: "nav.goSocial", keys: ["g then c"], desc: "Go to Social" },
    { id: "nav.goNewsletters", keys: ["g then n"], desc: "Go to Newsletters" },
    { id: "nav.goTasks", keys: ["g then k"], desc: "Go to Tasks" },
    { id: "nav.goAttachments", keys: ["g then a"], desc: "Go to Attachments" },
    { id: "nav.goTop", keys: ["Ctrl+ArrowUp"], desc: "Go to top of list" },
    { id: "nav.escape", keys: ["Escape"], desc: "Close / Go back" },
  ]},
  { category: "Actions", items: [
    { id: "action.compose", keys: ["c"], desc: "Compose new email" },
    { id: "action.reply", keys: ["r"], desc: "Reply" },
    { id: "action.replyAll", keys: ["a"], desc: "Reply All" },
    { id: "action.forward", keys: ["f"], desc: "Forward" },
    { id: "action.archive", keys: ["e"], desc: "Archive" },
    { id: "action.delete", keys: ["#", "Backspace", "Delete"], desc: "Delete" },
    { id: "action.undo", keys: ["Ctrl+Z"], desc: "Undo archive, move or delete" },
    { id: "action.spam", keys: ["!"], desc: "Report Spam / Not Spam" },
    { id: "action.star", keys: ["s"], desc: "Star / Unstar" },
    { id: "action.pin", keys: ["p"], desc: "Pin / Unpin" },
    { id: "action.unsubscribe", keys: ["u"], desc: "Unsubscribe" },
    { id: "action.mute", keys: ["m"], desc: "Mute / Unmute" },
    { id: "action.createTaskFromEmail", keys: ["t"], desc: "Create task from email (AI)" },
    { id: "action.summarizeThread", keys: ["z"], desc: "Summarize thread (AI)" },
    { id: "action.moveToFolder", keys: ["v"], desc: "Move to folder/label" },
    { id: "action.label", keys: ["l"], desc: "Label" },
    { id: "action.selectNext", keys: ["Shift+ArrowDown"], desc: "Extend selection down" },
    { id: "action.selectPrev", keys: ["Shift+ArrowUp"], desc: "Extend selection up" },
    { id: "action.selectAll", keys: ["Ctrl+A"], desc: "Select all" },
    { id: "action.selectFromHere", keys: ["Ctrl+Shift+A"], desc: "Select all from here" },
  ]},
  { category: "App", items: [
    { id: "app.commandPalette", keys: ["Ctrl+Shift+P"], desc: "Command palette" },
    { id: "app.search", keys: ["Ctrl+K"], desc: "Search mail" },
    { id: "app.settings", keys: ["Ctrl+,"], desc: "Open settings" },
    { id: "app.toggleSidebar", keys: ["Ctrl+Shift+E"], desc: "Toggle sidebar" },
    { id: "app.send", keys: ["Ctrl+Enter"], desc: "Send email" },
    { id: "app.askInbox", keys: ["i"], desc: "Ask AI about your inbox" },
    { id: "app.help", keys: ["?"], desc: "Show keyboard shortcuts" },
    { id: "app.syncFolder", keys: ["F5"], desc: "Sync current folder" },
  ]},
  { category: "Composer", items: [
    { id: "composer.bold", keys: ["Ctrl+B"], desc: "Bold" },
    { id: "composer.italic", keys: ["Ctrl+I"], desc: "Italic" },
    { id: "composer.underline", keys: ["Ctrl+U"], desc: "Underline" },
  ]},
];

/**
 * Build a flat map of shortcut ID -> default key bindings.
 */
export function getDefaultKeyMap(): KeyMap {
  const map: KeyMap = {};
  for (const cat of SHORTCUTS) {
    for (const item of cat.items) {
      map[item.id] = item.keys;
    }
  }
  return map;
}
