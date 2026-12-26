import type { DbTask } from "@/services/db/tasks";
import {
  bodyShowsAnchor,
  resolveSourceMessages,
  taskFromSelection,
  todoLine,
  todoMarksForMessage,
} from "./taskSource";

const anchor = { text: "sign it", exact: "signit", prefix: "", suffix: "", rfcMessageId: "<1@x>" };
const task = (over: Partial<DbTask> = {}) => ({
  id: "t", thread_account_id: "acc", source_message_id: "old", is_completed: 0,
  source_anchor: JSON.stringify(anchor), ...over,
}) as DbTask;

describe("taskSource", () => {
  it("keeps a short selection as the title and a long one readable", () => {
    expect(taskFromSelection("Call Anna")).toEqual({ title: "Call Anna" });
    const long = "word ".repeat(60).trim();
    const result = taskFromSelection(long);
    expect(result.title.length).toBeLessThanOrEqual(121);
    expect(result.title).toMatch(/word…$/);
    expect(result.description).toBe(long);
  });

  it("follows a message that got a new id by moving folder", () => {
    const [moved] = resolveSourceMessages([task()], [{ id: "new", message_id_header: "<1@x>" }]);
    expect(moved!.source_message_id).toBe("new");
    const [gone] = resolveSourceMessages([task()], [{ id: "other", message_id_header: "<2@x>" }]);
    expect(gone!.source_message_id).toBe("old");
  });

  it("marks only the message and the mailbox the task came from", () => {
    expect(todoMarksForMessage([task()], "acc", "old")).toHaveLength(1);
    expect(todoMarksForMessage([task()], "other", "old")).toHaveLength(0);
    expect(todoMarksForMessage([task()], "acc", "m2")).toHaveLength(0);
    const subject = JSON.stringify({ ...anchor, field: "subject" });
    expect(todoMarksForMessage([task({ source_anchor: subject })], "acc", "old")).toHaveLength(0);
  });

  it("knows whether a trimmed body still shows the text", () => {
    expect(bodyShowsAnchor("<p>please <b>sign</b> it</p>", null, anchor)).toBe(true);
    expect(bodyShowsAnchor(null, "please sign\nit", anchor)).toBe(true);
    expect(bodyShowsAnchor("<p>please</p>", "sign it", anchor)).toBe(false);
  });

  it("joins the facing sides, whichever side the list is on", () => {
    const left = { left: 0, right: 100, top: 10, bottom: 30 };
    const right = { left: 300, right: 400, top: 50, bottom: 70 };
    expect(todoLine(right, null, left, null)).toMatchObject({
      from: { x: 300, y: 60 }, to: { x: 100, y: 20 }, reachesText: true,
    });
    expect(todoLine(left, null, right, null)).toMatchObject({
      from: { x: 100, y: 20 }, to: { x: 300, y: 60 },
    });
  });

  it("ends beside a list that lies over the text", () => {
    const row = { left: 300, right: 400, top: 50, bottom: 70 };
    const text = { left: 0, right: 380, top: 10, bottom: 30 };
    expect(todoLine(row, null, text, null).to.x).toBe(276);
  });

  it("stops at the edge when the text is scrolled away", () => {
    const row = { left: 300, right: 400, top: 50, bottom: 70 };
    const text = { left: 0, right: 100, top: -500, bottom: -480 };
    const pane = { left: 0, right: 280, top: 40, bottom: 600 };
    const line = todoLine(row, null, text, pane);
    expect(line.to.y).toBe(44);
    expect(line.reachesText).toBe(false);
  });
});
