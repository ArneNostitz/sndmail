// Runs in osascript (JavaScript for Automation), see task_apps.rs.
// Takes one JSON request and answers {"ok": …} or {"error": "…"}.
function run(argv) {
  const request = JSON.parse(argv[argv.length - 1]);
  let things;
  try {
    things = Application("com.culturedcode.ThingsMac");
    // Asking whether it runs does not start it; anything else would
    if (!things.running()) {
      if (request.op === "open" && !request.launch) {
        return JSON.stringify({ error: "waiting: Waiting for Things to be opened." });
      }
      things.launch();
    }
  } catch (error) {
    if (error.errorNumber === -1743) throw error;
    return JSON.stringify({ error: "Things is not installed on this Mac." });
  }

  const pad = (n) => String(n).padStart(2, "0");
  const readDate = (date) =>
    date ? { date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time: null } : null;
  const item = (id, title, notes, status, due, modified) => ({
    id,
    title,
    notes: notes || "",
    due: readDate(due),
    priority: 0,
    completed: status !== "open",
    modifiedAt: modified ? Math.floor(modified.getTime() / 1000) : null,
  });

  if (request.op === "open") {
    const ids = things.projects.id();
    const names = things.projects.name();
    const states = things.projects.status();
    let at = ids.indexOf(request.container);
    if (at < 0) at = names.findIndex((name, i) => name === request.name && states[i] === "open");
    const fresh = at < 0;
    let container = ids[at];
    if (fresh) {
      const project = things.Project({ name: request.name });
      things.projects.push(project);
      container = project.id();
    }
    const items = [];
    if (!fresh) {
      // One event per property for the whole list; per item it takes seconds
      const todos = things.projects.byId(container).toDos;
      const all = ["id", "name", "notes", "status", "dueDate", "modificationDate"].map((name) => todos[name]());
      all[0].forEach((_, i) => items.push(item(...all.map((values) => values[i]))));
      if (container === request.container) {
        const known = new Set(all[0]);
        const missing = request.linkedIds.filter((id) => !known.has(id));
        // Finished to-dos move to the Logbook, others may be in another project
        const trashed = missing.length > 0 ? new Set(things.lists.byId("TMTrashListSource").toDos.id()) : new Set();
        for (const id of missing) {
          const todo = things.toDos.byId(id);
          if (trashed.has(id) || !todo.exists()) continue;
          items.push(item(id, todo.name(), todo.notes(), todo.status(), todo.dueDate(), todo.modificationDate()));
        }
      }
    }
    return JSON.stringify({ ok: { container, fresh, items } });
  }

  if (request.op === "save") {
    let todo;
    if (request.id === null) {
      todo = things.ToDo({ name: request.item.title });
      things.projects.byId(request.container).toDos.push(todo);
    } else {
      todo = things.toDos.byId(request.id);
    }
    const { title, notes, due, completed } = request.item;
    for (const field of request.changed) {
      if (field === "title") todo.name = title;
      else if (field === "notes") todo.notes = notes;
      else if (field === "completed") todo.status = completed ? "completed" : "open";
      else if (field === "due" && due) {
        const [year, month, day] = due.date.split("-").map(Number);
        todo.dueDate = new Date(year, month - 1, day);
      } else if (field === "due" && request.id !== null) {
        todo.dueDate = null;
      }
    }
    return JSON.stringify({ ok: todo.id() });
  }

  const todo = things.toDos.byId(request.id);
  if (todo.exists()) things.delete(todo);
  return JSON.stringify({ ok: null });
}
