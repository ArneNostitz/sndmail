import { useMatches } from "@tanstack/react-router";

/**
 * Safely call useMatches — returns [] when no router context is available
 * (e.g. in pop-out ThreadWindow which has no RouterProvider).
 */
function useMatchesSafe() {
  try {
    return useMatches();
  } catch {
    return [];
  }
}

/**
 * Derive the active label from the current route.
 * Returns the same string format as the old uiStore.activeLabel.
 */
export function useActiveLabel(): string {
  const matches = useMatchesSafe();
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
    if (match.routeId === "/calendar") {
      return "calendar";
    }
    // Without these the sidebar falls through to "inbox" and highlights the
    // wrong entry while the page itself is open
    if (match.routeId === "/tasks") {
      return "tasks";
    }
    if (match.routeId === "/attachments") {
      return "attachments";
    }
    if (match.routeId === "/help/$topic" || match.routeId === "/help") {
      return "help";
    }
  }
  return "inbox";
}

/**
 * Get the selected thread ID from route params, or null if no thread is selected.
 */
export function useSelectedThreadId(): string | null {
  const matches = useMatchesSafe();
  for (const match of matches) {
    const params = match.params as Record<string, string>;
    if (params["threadId"]) {
      return params["threadId"];
    }
  }
  return null;
}

/** An external selection stays account-scoped through asynchronous list reloads.
 * The scope belongs only to that thread, so navigating to another row releases it.
 */
export function useLinkedAccountId(): string | null {
  const matches = useMatchesSafe();
  for (const match of matches) {
    const params = match.params as Record<string, string>;
    const search = (match as { search?: Record<string, unknown> }).search;
    if (params["threadId"] && search?.["linkedThread"] === params["threadId"] && typeof search["account"] === "string") {
      return search["account"];
    }
  }
  return null;
}

/**
 * Get the active category from search params (only relevant on inbox in split mode).
 */
export function useActiveCategory(): string {
  const matches = useMatchesSafe();
  for (const match of matches) {
    const search = (match as { search?: Record<string, unknown> }).search;
    if (search && typeof search["category"] === "string") {
      return search["category"];
    }
  }
  return "Primary";
}

/**
 * Get the search query from search params.
 */
export function useSearchQuery(): string {
  const matches = useMatchesSafe();
  for (const match of matches) {
    const search = (match as { search?: Record<string, unknown> }).search;
    if (search && typeof search["q"] === "string") {
      return search["q"];
    }
  }
  return "";
}

/**
 * The senders and hosts whose mail is open as one thread, as the raw search
 * param — a string, so it is a stable dependency. Empty when none is.
 */
export function usePeopleParam(): string {
  const matches = useMatchesSafe();
  for (const match of matches) {
    const search = (match as { search?: Record<string, unknown> }).search;
    if (search && typeof search["people"] === "string") {
      return search["people"];
    }
  }
  return "";
}
