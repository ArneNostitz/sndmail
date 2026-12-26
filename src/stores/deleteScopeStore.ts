import { create } from "zustand";

/** What a normal delete takes from a conversation in an ordinary list. */
export type DeleteScope = "newest" | "conversation";

export const DELETE_SCOPE_SETTING = "delete_scope";

export interface DeleteScopeQuestion {
  conversations: number;
  /** All emails in those conversations */
  emails: number;
  /** Who wrote the newest email, when there is one conversation */
  sender: string | null;
}

export interface DeleteScopeAnswer {
  scope: DeleteScope;
  remember: boolean;
}

interface DeleteScopeState {
  question: DeleteScopeQuestion | null;
  resolve: ((answer: DeleteScopeAnswer | null) => void) | null;
  /** Shows the dialog; null means the user backed out. */
  ask: (question: DeleteScopeQuestion) => Promise<DeleteScopeAnswer | null>;
  answer: (answer: DeleteScopeAnswer | null) => void;
}

export const useDeleteScopeStore = create<DeleteScopeState>((set, get) => ({
  question: null,
  resolve: null,
  ask: (question) => {
    get().answer(null);
    return new Promise((resolve) => set({ question, resolve }));
  },
  answer: (answer) => {
    get().resolve?.(answer);
    set({ question: null, resolve: null });
  },
}));
