import { extractTaskFromThread as aiExtract } from "./aiService";
import type { DbMessage } from "@/services/db/messages";
import { NO_DUE, makeDue, type TaskDue } from "@/services/tasks/taskDue";
import type { TaskPriority } from "@/services/db/tasks";

export interface ExtractedTask {
  title: string;
  description: string | null;
  dueDate: number | null;
  dueHasTime: boolean;
  priority: TaskPriority;
}

const VALID_PRIORITIES = new Set<TaskPriority>(["none", "low", "medium", "high", "urgent"]);

/** `2026-12-30` or `2026-12-30T15:30`, in the user's own time. */
function parseDue(value: unknown): TaskDue {
  if (typeof value !== "string") return NO_DUE;
  const [day = "", time = ""] = value.trim().split(/[T ]/);
  return makeDue(day, time);
}

/**
 * Extract a task from a thread using AI, with robust parsing of the result.
 */
export async function extractTask(
  threadId: string,
  accountId: string,
  messages: DbMessage[],
  selectedText?: string,
): Promise<ExtractedTask> {
  const raw = await aiExtract(threadId, accountId, messages, selectedText);

  try {
    // Extract JSON from potential markdown code fences
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("No JSON found in AI response");

    const parsed = JSON.parse(jsonMatch[0]) as {
      title?: string;
      description?: string;
      dueDate?: unknown;
      priority?: string;
    };

    const subject = messages[0]?.subject ?? "Email task";

    return {
      title: (typeof parsed.title === "string" && parsed.title.trim())
        ? parsed.title.trim()
        : `Follow up on: ${subject}`,
      description: typeof parsed.description === "string" ? parsed.description : null,
      ...parseDue(parsed.dueDate),
      priority: VALID_PRIORITIES.has(parsed.priority as TaskPriority)
        ? (parsed.priority as TaskPriority)
        : "medium",
    };
  } catch {
    // Fallback if parsing fails
    const subject = messages[0]?.subject ?? "Email task";
    return {
      title: `Follow up on: ${subject}`,
      description: null,
      ...NO_DUE,
      priority: "medium",
    };
  }
}
