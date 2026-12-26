import { router } from "./index";
import { useUIStore } from "@/stores/uiStore";
import { parsePeopleScope } from "@/utils/peopleScope";

/** Known system labels that map to /mail/$label */
const SYSTEM_LABELS = new Set([
  "inbox", "conversations", "starred", "snoozed", "sent", "drafts", "trash", "spam", "all",
]);

/**
 * Navigate to a label/view. Handles routing for system labels, custom labels,
 * smart folders, and special views (settings, calendar).
 */
export function navigateToLabel(
  label: string,
  opts?: { category?: string; threadId?: string; accountId?: string },
): void {
  if (label === "settings") {
    // Settings is a dialog, not a route — open it over the current view.
    useUIStore.getState().toggleSettings("general");
    return;
  }

  if (label === "tasks") {
    router.navigate({ to: "/tasks" });
    return;
  }

  if (label === "attachments") {
    router.navigate({ to: "/attachments" });
    return;
  }

  if (label === "calendar") {
    router.navigate({ to: "/calendar" });
    return;
  }

  if (label === "help") {
    router.navigate({ to: "/help/$topic", params: { topic: "getting-started" } });
    return;
  }

  if (label.startsWith("smart-folder:")) {
    const folderId = label.replace("smart-folder:", "");
    if (opts?.threadId) {
      router.navigate({
        to: "/smart-folder/$folderId/thread/$threadId",
        params: { folderId, threadId: opts.threadId },
      });
    } else {
      router.navigate({
        to: "/smart-folder/$folderId",
        params: { folderId },
      });
    }
    return;
  }

  if (SYSTEM_LABELS.has(label)) {
    const search: Record<string, string> = {};
    if (opts?.category) search["category"] = opts.category;
    if (opts?.accountId && opts.threadId) {
      search["account"] = opts.accountId;
      search["linkedThread"] = opts.threadId;
    }
    if (opts?.threadId) {
      router.navigate({
        to: "/mail/$label/thread/$threadId",
        params: { label, threadId: opts.threadId },
        search,
      });
    } else {
      router.navigate({
        to: "/mail/$label",
        params: { label },
        search,
      });
    }
    return;
  }

  // Custom user label
  if (opts?.threadId) {
    router.navigate({
      to: "/label/$labelId/thread/$threadId",
      params: { labelId: label, threadId: opts.threadId },
    });
  } else {
    router.navigate({
      to: "/label/$labelId",
      params: { labelId: label },
    });
  }
}

/**
 * Navigate to a thread within the current mail context.
 * Appends /thread/$threadId to the current route.
 */
export function navigateToThread(threadId: string): void {
  const { location } = router.state;
  const pathname = location.pathname;
  // A deliberate list/keyboard selection supersedes an external selection,
  // including selecting the same provider thread ID in a different account.
  const search = { ...location.search } as Record<string, string>;
  delete search["account"];
  delete search["linkedThread"];
  delete search["people"];

  // Already on a mail/$label route
  const mailMatch = pathname.match(/^\/mail\/([^/]+)/);
  if (mailMatch) {
    router.navigate({
      to: "/mail/$label/thread/$threadId",
      params: { label: mailMatch[1]!, threadId },
      search,
    });
    return;
  }

  // On a custom label route
  const labelMatch = pathname.match(/^\/label\/([^/]+)/);
  if (labelMatch) {
    router.navigate({
      to: "/label/$labelId/thread/$threadId",
      params: { labelId: labelMatch[1]!, threadId },
      search,
    });
    return;
  }

  // On a smart folder route
  const sfMatch = pathname.match(/^\/smart-folder\/([^/]+)/);
  if (sfMatch) {
    router.navigate({
      to: "/smart-folder/$folderId/thread/$threadId",
      params: { folderId: sfMatch[1]!, threadId },
      search,
    });
    return;
  }

  // Fallback: navigate to inbox with thread
  router.navigate({
    to: "/mail/$label/thread/$threadId",
    params: { label: "inbox", threadId },
  });
}

/**
 * Show every email from these senders and hosts in the reading pane, or put
 * the pane back when the list is empty.
 *
 * The list behind it stays where it is — label, selected thread and all — and
 * the scope lives in the URL, so Back returns to the thread it came from.
 */
export function navigateToPeople(entries: string[]): void {
  const { pathname, search: current } = router.state.location;
  const onMail = /^\/(mail|label|smart-folder)\//.test(pathname);
  const search = { ...(onMail ? current : {}) } as Record<string, string>;
  const scope = parsePeopleScope(entries.join(","));
  if (scope.length > 0) search["people"] = scope.join(",");
  else delete search["people"];
  // "." rather than the pathname: a label id in it may hold characters the
  // router would read as a route pattern
  if (onMail) router.navigate({ to: ".", search });
  else router.navigate({ to: "/mail/$label", params: { label: "inbox" }, search });
}

/** Pop-out windows render one thread with no router, so there is nowhere to open it. */
export function canOpenPeople(): boolean {
  return !new URLSearchParams(window.location.search).has("thread");
}

/** Whether a people thread currently covers the reading pane. */
export function isPeopleOpen(): boolean {
  return openPeople().length > 0;
}

/** Whose people thread covers the reading pane, if one does. */
export function openPeople(): string[] {
  const { people } = router.state.location.search as Record<string, unknown>;
  return parsePeopleScope(typeof people === "string" ? people : null);
}

/**
 * Open the settings dialog on an optional tab.
 *
 * Settings is an overlay rather than a route, so this leaves the current
 * location untouched — the user returns to the same mail view on close.
 */
export function navigateToSettings(tab = "general"): void {
  useUIStore.getState().openSettings(tab);
}

/**
 * Navigate to help with an optional topic.
 */
export function navigateToHelp(topic = "getting-started"): void {
  router.navigate({ to: "/help/$topic", params: { topic } });
}

/**
 * Navigate back (deselect thread → go to parent list route).
 */
export function navigateBack(): void {
  const { location } = router.state;
  const pathname = location.pathname;

  // Leave the people thread first; what it covered is still open underneath
  if (isPeopleOpen()) {
    navigateToPeople([]);
    return;
  }

  // If on a thread sub-route, go to parent
  const mailThreadMatch = pathname.match(/^\/mail\/([^/]+)\/thread\//);
  if (mailThreadMatch) {
    router.navigate({
      to: "/mail/$label",
      params: { label: mailThreadMatch[1]! },
      search: location.search as Record<string, string>,
    });
    return;
  }

  const labelThreadMatch = pathname.match(/^\/label\/([^/]+)\/thread\//);
  if (labelThreadMatch) {
    router.navigate({
      to: "/label/$labelId",
      params: { labelId: labelThreadMatch[1]! },
      search: location.search as Record<string, string>,
    });
    return;
  }

  const sfThreadMatch = pathname.match(/^\/smart-folder\/([^/]+)\/thread\//);
  if (sfThreadMatch) {
    router.navigate({
      to: "/smart-folder/$folderId",
      params: { folderId: sfThreadMatch[1]! },
      search: location.search as Record<string, string>,
    });
    return;
  }

  // Not on a thread route — navigate to inbox
  router.navigate({ to: "/mail/$label", params: { label: "inbox" } });
}

/**
 * Get the active label from the current router state (non-React helper).
 */
export function getActiveLabel(): string {
  const matches = router.state.matches;
  for (const match of matches) {
    if (match.routeId === "/mail/$label" || match.routeId === "/mail/$label/thread/$threadId") {
      return (match.params as { label: string }).label;
    }
    if (match.routeId === "/label/$labelId" || match.routeId === "/label/$labelId/thread/$threadId") {
      return (match.params as { labelId: string }).labelId;
    }
    if (match.routeId === "/smart-folder/$folderId" || match.routeId === "/smart-folder/$folderId/thread/$threadId") {
      return `smart-folder:${(match.params as { folderId: string }).folderId}`;
    }
    if (match.routeId === "/settings/$tab" || match.routeId === "/settings") {
      return "settings";
    }
    if (match.routeId === "/attachments") {
      return "attachments";
    }
    if (match.routeId === "/tasks") {
      return "tasks";
    }
    if (match.routeId === "/calendar") {
      return "calendar";
    }
    if (match.routeId === "/help/$topic" || match.routeId === "/help") {
      return "help";
    }
  }
  return "inbox";
}

/**
 * Get the selected thread ID from the current router state (non-React helper).
 */
export function getSelectedThreadId(): string | null {
  const matches = router.state.matches;
  for (const match of matches) {
    const params = match.params as Record<string, string>;
    if (params["threadId"]) {
      return params["threadId"];
    }
  }
  return null;
}
