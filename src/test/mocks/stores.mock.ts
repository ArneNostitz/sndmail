import { vi } from "vitest";

export function createMockUIStoreState(overrides: Record<string, unknown> = {}) {
  return {
    isOnline: true,
    setPendingOpsCount: vi.fn(),
    ...overrides,
  };
}

export function createMockThreadStoreState(
  overrides: Record<string, unknown> = {},
) {
  // The rows on screen are the loaded ones unless a test says otherwise
  const threads = (overrides["threads"] ?? []) as { id: string }[];
  return {
    threads,
    visibleThreadIds: threads.map((t) => t.id),
    threadMap: new Map(threads.map((t) => [t.id, t])),
    cachedThreads: new Map(),
    updateThread: vi.fn(),
    removeThread: vi.fn(),
    beginThreadRemoval: vi.fn(),
    removeThreads: vi.fn(),
    ...overrides,
  };
}

export function createMockAccountStoreState(
  overrides: Record<string, unknown> = {},
) {
  return {
    accounts: [],
    activeAccountId: null,
    ...overrides,
  };
}
