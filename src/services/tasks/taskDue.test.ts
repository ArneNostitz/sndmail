import { NO_DUE, daysUntilDue, dueInputs, dueState, formatDue, makeDue } from "./taskDue";
import { setTimeFormatPreference } from "@/utils/date";

const now = new Date(2026, 11, 28, 16, 0);

describe("taskDue", () => {
  it("round-trips a day with and without a time", () => {
    const whole = makeDue("2026-12-30");
    expect(whole.dueHasTime).toBe(false);
    expect(new Date(whole.dueDate! * 1000)).toEqual(new Date(2026, 11, 30));
    expect(dueInputs(whole)).toEqual({ day: "2026-12-30", time: "" });
    const timed = makeDue("2026-12-30", "15:30");
    expect(timed.dueHasTime).toBe(true);
    expect(dueInputs(timed)).toEqual({ day: "2026-12-30", time: "15:30" });
    // Midnight is a time like any other
    expect(makeDue("2026-12-30", "00:00").dueHasTime).toBe(true);
    expect(makeDue("", "15:30")).toEqual(NO_DUE);
  });

  it("does not call a whole-day task late on its own day", () => {
    expect(dueState(makeDue("2026-12-28").dueDate!, false, now)).toBe("soon");
    expect(dueState(makeDue("2026-12-27").dueDate!, false, now)).toBe("overdue");
    expect(dueState(makeDue("2026-12-28", "15:59").dueDate!, true, now)).toBe("overdue");
    expect(dueState(makeDue("2026-12-31").dueDate!, false, now)).toBe("later");
  });

  it("names the day, and the time when there is one", () => {
    setTimeFormatPreference("24h");
    const label = (day: string, time?: string) => {
      const due = makeDue(day, time);
      return formatDue(due.dueDate!, due.dueHasTime, now);
    };
    expect(label("2026-12-28")).toBe("Today");
    expect(label("2026-12-29", "15:30")).toBe("Tomorrow, 15:30");
    expect(label("2026-12-26")).toBe("2d overdue");
    expect(label("2027-02-03")).toContain("2027");
    setTimeFormatPreference("system");
  });

  it("counts days across a clock change", () => {
    expect(daysUntilDue(makeDue("2026-03-30").dueDate!, new Date(2026, 2, 28, 12))).toBe(2);
  });
});
