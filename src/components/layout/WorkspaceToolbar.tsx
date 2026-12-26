import { ChevronRight, Plus } from "lucide-react";
import { AccountSwitcher } from "../accounts/AccountSwitcher";
import { useComposerStore } from "@/stores/composerStore";
import { useHistoryNav } from "@/hooks/useHistoryNav";
import { SearchBar } from "../search/SearchBar";
import { WindowControls } from "./TitleBar";

import { Tooltip } from "@/components/ui/Tooltip";
interface WorkspaceToolbarProps {
  onAddAccount: () => void;
}

/**
 * The window controls and primary mailbox controls share one unobtrusive
 * canvas-level bar. Mail navigation itself remains in the left rail.
 */
export function WorkspaceToolbar({ onAddAccount }: WorkspaceToolbarProps) {
  const openComposer = useComposerStore((s) => s.openComposer);
  const { back, forward, canGoBack } = useHistoryNav();

  return (
    <header className="workspace-toolbar grid h-12 shrink-0 items-center gap-2 px-3" data-tauri-drag-region>
      <div className="flex items-center gap-2" data-tauri-drag-region>
        <div className="shrink-0" data-tauri-drag-region>
          <WindowControls />
        </div>
        <div className="w-52 shrink-0">
          <AccountSwitcher collapsed={false} onAddAccount={onAddAccount} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip content="Back"><button
            onClick={back}
            disabled={!canGoBack}

            className="toolbar-icon-button"
          >
            <ChevronRight size={17} className="rotate-180" />
          </button></Tooltip>
          <Tooltip content="Forward"><button onClick={forward}  className="toolbar-icon-button">
            <ChevronRight size={17} />
          </button></Tooltip>
        </div>
      </div>
      <div className="min-w-0">
        <SearchBar />
      </div>
      <button
        onClick={() => openComposer()}
        className="toolbar-compose interactive-btn flex shrink-0 items-center gap-2 justify-self-end rounded-lg px-3 py-1.5 text-sm font-medium"
      >
        <Plus size={16} />
        Compose
      </button>
    </header>
  );
}
