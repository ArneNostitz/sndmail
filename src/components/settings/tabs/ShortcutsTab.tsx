import { useCallback, useEffect, useState } from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { SHORTCUTS } from "@/constants/shortcuts";
import { SHORTCUT_PRESETS, getPresetKeyMap, type ShortcutPresetId } from "@/constants/shortcutPresets";
import { findShortcutOwner, sameKeys, useShortcutStore } from "@/stores/shortcutStore";
import { reportError } from "@/stores/toastStore";
import { useShortcutRecorder } from "@/hooks/useShortcutRecorder";
import {
  registerComposeShortcut,
  getCurrentShortcut,
  DEFAULT_SHORTCUT,
} from "@/services/globalShortcut";
import { formatShortcut } from "@/utils/formatShortcut";
import { keysConflict } from "@/utils/shortcutKeys";
import { Section } from "../SettingsSection";

/** Keys that start a two-key shortcut when one is being recorded. */
const SEQUENCE_PREFIXES = ["g", "*"];

/** The row of the shortcut that works outside the app. */
const QUICK_COMPOSE = "quick-compose";

const KEY_CLASS =
  "inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md font-mono bg-bg-tertiary text-text-secondary border border-border-primary";

interface Conflict {
  /** The row the key was meant for */
  id: string;
  key: string;
  /** The action that has it */
  ownerId: string;
}

function describe(id: string): string {
  if (id === QUICK_COMPOSE) return "Quick compose";
  return SHORTCUTS.flatMap((section) => section.items).find((item) => item.id === id)?.desc ?? id;
}

/** In-app key bindings, and the one shortcut that works outside the app. */
export function ShortcutsTab() {
  const keyMap = useShortcutStore((s) => s.keyMap);
  const presetId = useShortcutStore((s) => s.presetId);
  const addKey = useShortcutStore((s) => s.addKey);
  const removeKey = useShortcutStore((s) => s.removeKey);
  const resetKey = useShortcutStore((s) => s.resetKey);
  const resetAll = useShortcutStore((s) => s.resetAll);
  const applyPreset = useShortcutStore((s) => s.applyPreset);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [recordedPrefix, setRecordedPrefix] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [pendingPreset, setPendingPreset] = useState<ShortcutPresetId | null>(null);
  const [composeShortcut, setComposeShortcut] = useState(DEFAULT_SHORTCUT);

  useEffect(() => {
    const current = getCurrentShortcut();
    if (current) setComposeShortcut(current);
  }, []);

  const startRecording = (id: string | null) => {
    setRecordingId(id);
    setRecordedPrefix(null);
    setConflict(null);
  };

  const handleGlobalRecord = useCallback((shortcut: string) => {
    setRecordingId(null);
    if (shortcut === "Escape") return;
    const ownerId = findShortcutOwner(useShortcutStore.getState().keyMap, QUICK_COMPOSE, shortcut);
    if (ownerId) {
      setConflict({ id: QUICK_COMPOSE, key: shortcut, ownerId });
      return;
    }
    registerComposeShortcut(shortcut)
      .then(() => setComposeShortcut(shortcut))
      .catch((err) => reportError("Couldn't set the Quick compose shortcut", err));
  }, []);

  const handleKeyRecord = useCallback((shortcut: string) => {
    if (!recordingId) return;
    setRecordingId(null);
    setRecordedPrefix(null);
    // Escape gives up, except for the one action it belongs to
    if (shortcut.endsWith("Escape") && recordingId !== "nav.escape") return;
    const ownerId = keysConflict(shortcut, composeShortcut)
      ? QUICK_COMPOSE
      : addKey(recordingId, shortcut);
    if (ownerId) setConflict({ id: recordingId, key: shortcut, ownerId });
  }, [recordingId, addKey, composeShortcut]);

  useShortcutRecorder(recordingId === QUICK_COMPOSE, handleGlobalRecord, {
    commandModifierLabel: "CmdOrCtrl",
  });
  useShortcutRecorder(recordingId !== null && recordingId !== QUICK_COMPOSE, handleKeyRecord, {
    prefixes: SEQUENCE_PREFIXES,
    onPrefix: setRecordedPrefix,
  });

  /**
   * Quick compose is caught by the system before the app sees it, so a preset
   * key that equals it would be a second action that never runs.
   */
  const restoreKeys = (restore: () => void) => {
    startRecording(null);
    restore();
    for (const [id, keys] of Object.entries(useShortcutStore.getState().keyMap)) {
      const lost = keys.find((key) => keysConflict(key, composeShortcut));
      if (lost) removeKey(id, lost);
    }
  };

  const preset = getPresetKeyMap(presetId);
  const presetLabel = SHORTCUT_PRESETS.find((p) => p.id === presetId)?.label;
  const hasCustom = Object.keys(preset).some((id) => !sameKeys(preset[id], keyMap[id]));

  const conflictNotice = (id: string) => conflict?.id === id && (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 mt-1.5 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-text-primary">
      <span>
        <kbd className="font-mono">{formatShortcut(conflict.key)}</kbd> is already used by “{describe(conflict.ownerId)}”.
      </span>
      <span className="flex gap-1">
        {id !== QUICK_COMPOSE && conflict.ownerId !== QUICK_COMPOSE && (
          <Button
            size="xs"
            onClick={() => {
              addKey(id, conflict.key, { move: true });
              setConflict(null);
            }}
          >
            Use it here instead
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => setConflict(null)}>Dismiss</Button>
      </span>
    </div>
  );

  return (
    <>
      <Section title="Preset">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-text-tertiary">
            Start from the keys you already know.
            {hasCustom && ` You have changed some of the ${presetLabel} keys.`}
          </p>
          <div role="radiogroup" aria-label="Shortcut preset" className="flex shrink-0 rounded-lg bg-bg-tertiary p-0.5">
            {SHORTCUT_PRESETS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={presetId === id}
                onClick={() => {
                  if (id === presetId) return;
                  if (hasCustom) setPendingPreset(id);
                  else restoreKeys(() => applyPreset(id));
                }}
                className={`px-3 py-1 rounded-md text-xs transition-colors ${
                  presetId === id
                    ? "bg-bg-primary text-text-primary shadow-sm"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </Section>
      <ConfirmDialog
        isOpen={pendingPreset !== null}
        onClose={() => setPendingPreset(null)}
        onConfirm={() => {
          if (pendingPreset) restoreKeys(() => applyPreset(pendingPreset));
          setPendingPreset(null);
        }}
        title="Replace your shortcuts?"
        message="Switching presets replaces the shortcuts you changed yourself."
        confirmLabel="Switch preset"
      />

      <Section title="Global Shortcut">
        <div>
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm text-text-secondary">Quick compose</span>
              <p className="text-xs text-text-tertiary mt-0.5">
                Open compose window from any app
              </p>
            </div>
            <div className="flex items-center gap-2">
              <kbd className={KEY_CLASS}>{formatShortcut(composeShortcut)}</kbd>
              <button
                onClick={() => startRecording(recordingId === QUICK_COMPOSE ? null : QUICK_COMPOSE)}
                onBlur={() => { if (recordingId === QUICK_COMPOSE) startRecording(null); }}
                className={`text-xs px-2.5 py-1 rounded-md transition-colors ${
                  recordingId === QUICK_COMPOSE
                    ? "bg-accent text-white"
                    : "bg-bg-tertiary text-text-secondary hover:text-text-primary border border-border-primary"
                }`}
              >
                {recordingId === QUICK_COMPOSE ? "Press keys..." : "Change"}
              </button>
            </div>
          </div>
          {conflictNotice(QUICK_COMPOSE)}
        </div>
      </Section>

      <div className="flex items-center justify-between mb-4">
        <p className="text-sm text-text-tertiary">
          An action can have several shortcuts, but each shortcut belongs to one action.
          Press + and then the keys, or g and a second key for a two-key shortcut.
        </p>
        {hasCustom && (
          <button
            onClick={() => restoreKeys(resetAll)}
            className="text-xs text-accent hover:text-accent-hover transition-colors shrink-0 ml-4"
          >
            Reset all
          </button>
        )}
      </div>
      {SHORTCUTS.map((section) => (
        <Section key={section.category} title={section.category}>
          <div className="space-y-1">
            {section.items.map((item) => {
              const keys = keyMap[item.id] ?? [];
              const isRecording = recordingId === item.id;

              return (
                <div key={item.id} className="py-1.5 px-1">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm text-text-secondary">{item.desc}</span>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {!sameKeys(preset[item.id], keys) && (
                        <Tooltip content={`Reset to ${preset[item.id]?.map((key) => formatShortcut(key)).join(", ")}`}>
                          <button
                            onClick={() => restoreKeys(() => resetKey(item.id))}
                            aria-label={`Reset ${item.desc}`}
                            className="p-1 rounded text-text-tertiary hover:text-text-primary"
                          >
                            <RotateCcw size={12} />
                          </button>
                        </Tooltip>
                      )}
                      {keys.length === 0 && !isRecording && (
                        <span className="text-xs text-text-tertiary">None</span>
                      )}
                      {keys.map((key) => (
                        <kbd key={key} className={KEY_CLASS}>
                          {formatShortcut(key)}
                          <button
                            onClick={() => { startRecording(null); removeKey(item.id, key); }}
                            aria-label={`Remove ${formatShortcut(key)} from ${item.desc}`}
                            className="-mr-0.5 rounded text-text-tertiary hover:text-text-primary"
                          >
                            <X size={11} />
                          </button>
                        </kbd>
                      ))}
                      <Tooltip content="Add a shortcut" enabled={!isRecording}>
                        <button
                          onClick={() => startRecording(isRecording ? null : item.id)}
                          onBlur={() => { if (isRecording) startRecording(null); }}
                          aria-label={isRecording ? undefined : `Add a shortcut for ${item.desc}`}
                          className={`text-xs rounded-md transition-colors ${
                            isRecording
                              ? "bg-accent text-white px-2.5 py-1"
                              : "p-1 text-text-tertiary hover:text-text-primary hover:bg-bg-hover"
                          }`}
                        >
                          {!isRecording ? <Plus size={14} /> : recordedPrefix ? `${recordedPrefix} then...` : "Press keys..."}
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                  {conflictNotice(item.id)}
                </div>
              );
            })}
          </div>
        </Section>
      ))}
    </>
  );
}
