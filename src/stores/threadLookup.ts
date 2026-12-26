import type { Thread, useThreadStore } from "./threadStore";

type ThreadState = ReturnType<typeof useThreadStore.getState>;

/**
 * Any thread the user can act on: a row of the loaded mailbox page, or one
 * that was opened or found from elsewhere. Search hits are only in the second
 * group, so looking in `threads` alone misses most of them.
 */
export function findThread(
  state: Pick<ThreadState, "threadMap" | "cachedThreads">,
  id: string,
): Thread | undefined {
  return state.threadMap.get(id) ?? state.cachedThreads.get(id);
}
