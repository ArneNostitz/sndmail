import { invoke } from "@tauri-apps/api/core";
import { getSetting } from "@/services/db/settings";
import { dayInput } from "../../taskDue";
import { cleanFields } from "../fields";
import { projectNoteFields, TaskNote } from "../taskNote";
import { CONTAINER_NAME, TaskSyncStale, TaskSyncWaiting, type TaskApp } from "../types";

export const OBSIDIAN_FOLDER_SETTING = "task_sync_obsidian_folder";

interface NoteFile {
  path: string;
  /** Null when there is no such note yet. */
  content: string | null;
  modifiedAt: number | null;
}

/** Tasks as a Markdown note in a folder of the user's vault. */
export const obsidianApp: TaskApp = {
  id: "obsidian",
  keepsTime: true,
  project: (fields) => projectNoteFields(cleanFields(fields)),

  async open() {
    const folder = await getSetting(OBSIDIAN_FOLDER_SETTING);
    if (!folder) throw new TaskSyncWaiting("Choose a folder in your vault.");
    const file = await invoke<NoteFile>("task_note_read", { folder, name: `${CONTAINER_NAME} tasks.md` });
    const note = new TaskNote(file.content ?? "");
    const today = dayInput(new Date());
    const items = new Map(
      [...note.read()].map(([id, fields]) => [id, { fields, modifiedAt: file.modifiedAt }]),
    );
    return {
      container: file.path,
      fresh: file.content === null,
      items,
      async create(fields, emailLink) {
        return note.add(fields, emailLink, today);
      },
      async update(id, fields, changed, emailLink) {
        note.update(id, fields, changed.has("notes"), emailLink, today);
      },
      async remove(id) {
        note.remove(id);
      },
      async commit() {
        const content = note.toString();
        if (content === (file.content ?? "")) return;
        const written = await invoke<boolean>("task_note_write", {
          path: file.path, expected: file.content, content,
        });
        if (!written) throw new TaskSyncStale("The note was edited at the same moment.");
      },
    };
  },
};
