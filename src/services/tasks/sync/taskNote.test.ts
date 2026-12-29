import { describe, expect, it } from "vitest";
import { projectNoteFields, TaskNote } from "./taskNote";
import type { TaskFields } from "./types";

const task = (fields: Partial<TaskFields> = {}): TaskFields => ({
  title: "Call Anna", notes: "", due: null, priority: "none", completed: false, ...fields,
});
const LINK = "sndmail://open?account=a&thread=t";
const TODAY = "2026-12-28";

describe("TaskNote", () => {
  it("writes the Tasks plugin's format and reads it back", () => {
    const note = new TaskNote("");
    const fields = task({
      notes: "- first\n\nsecond", due: { date: "2026-12-30", time: "15:30" }, priority: "medium",
    });
    const id = note.add(fields, LINK, TODAY);
    expect(note.toString()).toBe(
      `- [ ] Call Anna ⏰ 2026-12-30 15:30 🔼 📅 2026-12-30 ^${id}\n` +
      `  > - first\n  >\n  > second\n  >\n  > [Open email](${LINK})\n`,
    );
    expect(new TaskNote(note.toString()).read()).toEqual(new Map([[id, fields]]));
  });

  it("changes its own line only", () => {
    const text = [
      "# My tasks", "", "Some *prose* 📅 2026-01-01.",
      "* [ ] Pay rent #home 🔁 every month ➕ 2026-12-01 📅 2026-12-31 ^rent",
      "    - [ ] a subtask", "", "| a | b |", "",
    ].join("\n");
    const note = new TaskNote(text);
    expect(note.read()).toEqual(new Map([
      ["rent", task({ title: "Pay rent #home", due: { date: "2026-12-31", time: null } })],
    ]));
    expect(note.toString()).toBe(text);
    note.update("rent", task({ title: "Pay rent #home", due: { date: "2027-01-01", time: null }, completed: true }), false, null, TODAY);
    expect(note.toString()).toBe(text.replace(
      "* [ ] Pay rent #home 🔁 every month ➕ 2026-12-01 📅 2026-12-31 ^rent",
      "* [x] Pay rent #home 🔁 every month ➕ 2026-12-01 📅 2027-01-01 ✅ 2026-12-28 ^rent",
    ));
  });

  it("gives ids to new lines and to copies, not to finished ones", () => {
    const note = new TaskNote("- [ ] one\n- [ ] two ^a\n- [ ] two ^a\n- [x] old\n- [ ] ");
    const ids = [...note.read().keys()];
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(note.toString().split("\n")).toEqual([
      `- [ ] one ^${ids[0]}`, "- [ ] two ^a", `- [ ] two ^${ids[2]}`, "- [x] old", "- [ ] ",
    ]);
    expect([...note.read().keys()]).toEqual(ids);
  });

  it("reads the Reminder plugin's time after the date, and cancelled as done", () => {
    const read = (line: string) => [...new TaskNote(line).read().values()][0];
    expect(read("- [ ] A 📅 2026-12-30 9:05 ^a")?.due).toEqual({ date: "2026-12-30", time: "09:05" });
    expect(read("- [-] A ❌ 2026-12-30 ^a")).toMatchObject({ title: "A", completed: true });
    expect(read("- [/] A ^a")?.completed).toBe(false);
  });

  it("keeps a box mark that still fits", () => {
    const note = new TaskNote("- [/] A ^a");
    note.update("a", task({ title: "B" }), false, null, TODAY);
    expect(note.toString()).toBe("- [/] B ^a");
  });

  it("removes a task with its notes and nothing else", () => {
    const note = new TaskNote("- [ ] A ^a\n  > note\n- [ ] B ^b\n");
    note.remove("a");
    expect(note.toString()).toBe("- [ ] B ^b\n");
  });

  it("projects titles that look like fields to what will be read back", () => {
    const once = projectNoteFields(task({ title: "Trip 📅 2026-05-05" }));
    expect(once).toMatchObject({ title: "Trip", due: { date: "2026-05-05", time: null } });
    expect(projectNoteFields(once)).toEqual(once);
  });
});
