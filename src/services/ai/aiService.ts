import { dayInput } from "@/services/tasks/taskDue";
import { getActiveProvider } from "./providerManager";
import { callAi, callAiForHtml } from "./callAi";
import { asEmailContent, conversationBasis, formatThreadForPrompt } from "./threadPrompt";
import { getAiCache, setAiCache } from "@/services/db/aiCache";
import type { DbMessage } from "@/services/db/messages";
import {
  SUMMARIZE_PROMPT,
  COMPOSE_PROMPT,
  REPLY_PROMPT,
  IMPROVE_PROMPT,
  SHORTEN_PROMPT,
  FORMALIZE_PROMPT,
  CATEGORIZE_PROMPT,
  SMART_REPLY_PROMPT,
  ASK_INBOX_PROMPT,
  SMART_LABEL_PROMPT,
  EXTRACT_TASK_PROMPT,
} from "./prompts";

/** Characters of conversation sent along with a request. */
const THREAD_BUDGET = 6000;

export async function summarizeThread(
  threadId: string,
  accountId: string,
  messages: DbMessage[],
): Promise<string> {
  // Check cache first
  const basis = conversationBasis(messages);
  const cached = await getAiCache(accountId, threadId, "summary", basis);
  if (cached) return cached;

  const summary = await callAi(SUMMARIZE_PROMPT, formatThreadForPrompt(messages, THREAD_BUDGET));

  // Cache the result
  await setAiCache(accountId, threadId, "summary", basis, summary);
  return summary;
}

export async function composeFromPrompt(instructions: string): Promise<string> {
  return callAiForHtml(COMPOSE_PROMPT, instructions);
}

export async function generateReply(
  messages: DbMessage[],
  instructions?: string,
): Promise<string> {
  const thread = formatThreadForPrompt(messages, THREAD_BUDGET);
  return callAiForHtml(
    REPLY_PROMPT,
    instructions ? `${thread}\n\nInstructions: ${instructions}` : thread,
  );
}

export type TransformType = "improve" | "shorten" | "formalize";

export async function transformText(
  text: string,
  type: TransformType,
): Promise<string> {
  const prompts: Record<TransformType, string> = {
    improve: IMPROVE_PROMPT,
    shorten: SHORTEN_PROMPT,
    formalize: FORMALIZE_PROMPT,
  };
  return callAiForHtml(prompts[type], text);
}

export async function generateSmartReplies(
  threadId: string,
  accountId: string,
  messages: DbMessage[],
): Promise<string[]> {
  // Check cache first
  const basis = conversationBasis(messages);
  const cached = await getAiCache(accountId, threadId, "smart_replies", basis);
  if (cached) {
    try {
      return JSON.parse(cached) as string[];
    } catch {
      // Corrupted cache, regenerate
    }
  }

  const result = await callAi(SMART_REPLY_PROMPT, formatThreadForPrompt(messages, THREAD_BUDGET));

  // Parse JSON array from response
  let replies: string[];
  try {
    // Extract JSON array from the response (handle potential markdown wrapping)
    // Up to the last bracket: a reply may contain one itself
    const jsonMatch = result.match(/\[[\s\S]*\]/);
    replies = jsonMatch ? JSON.parse(jsonMatch[0]) as string[] : [result];
  } catch {
    // If parsing fails, split by newlines as fallback
    replies = result
      .split("\n")
      .map((l) => l.replace(/^\d+\.\s*/, "").trim())
      .filter(Boolean)
      .slice(0, 3);
  }

  // Validate and sanitize each reply
  replies = replies
    .filter((r): r is string => typeof r === "string")
    .map((r) => r.replace(/<[^>]*>/g, "").slice(0, 200));

  // Ensure exactly 3 replies
  while (replies.length < 3) replies.push("Thanks for the update.");
  replies = replies.slice(0, 3);

  // Cache the result
  await setAiCache(accountId, threadId, "smart_replies", basis, JSON.stringify(replies));
  return replies;
}

export async function askInbox(
  question: string,
  context: string,
): Promise<string> {
  const userContent = `${asEmailContent(context)}\n\nToday is ${new Date().toDateString()}.\nQuestion: ${question}`;
  return callAi(ASK_INBOX_PROMPT, userContent);
}

const VALID_CATEGORIES = new Set(["Primary", "Updates", "Promotions", "Social", "Newsletters"]);

export async function categorizeThreads(
  threads: { id: string; subject: string; snippet: string; fromAddress: string }[],
): Promise<Map<string, string>> {
  const input = threads
    .map((t) => asEmailContent(`ID:${t.id} | From:${t.fromAddress} | Subject:${t.subject} | ${t.snippet}`))
    .join("\n");

  const validThreadIds = new Set(threads.map((t) => t.id));

  const result = await callAi(CATEGORIZE_PROMPT, input);
  const categories = new Map<string, string>();

  for (const line of result.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;
    const threadId = trimmed.slice(0, colonIdx).trim();
    const category = trimmed.slice(colonIdx + 1).trim();
    // Validate: only accept known thread IDs and valid categories
    if (threadId && category && validThreadIds.has(threadId) && VALID_CATEGORIES.has(category)) {
      categories.set(threadId, category);
    }
  }

  return categories;
}

export async function classifyThreadsBySmartLabels(
  threads: { id: string; subject: string; snippet: string; fromAddress: string }[],
  labelRules: { labelId: string; description: string }[],
): Promise<Map<string, string[]>> {
  const labelDefs = labelRules
    .map((r) => `LABEL_ID:${r.labelId} — ${r.description}`)
    .join("\n");

  const threadData = threads
    .map((t) => asEmailContent(`ID:${t.id} | From:${t.fromAddress} | Subject:${t.subject} | ${t.snippet}`))
    .join("\n");

  const userContent = `Label definitions:\n${labelDefs}\n\nThreads:\n${threadData}`;

  const validThreadIds = new Set(threads.map((t) => t.id));
  const validLabelIds = new Set(labelRules.map((r) => r.labelId));

  const result = await callAi(SMART_LABEL_PROMPT, userContent);
  const assignments = new Map<string, string[]>();

  for (const line of result.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;
    const threadId = trimmed.slice(0, colonIdx).trim();
    const labelsPart = trimmed.slice(colonIdx + 1).trim();
    if (!threadId || !labelsPart || !validThreadIds.has(threadId)) continue;

    const labelIds = labelsPart
      .split(",")
      .map((l) => l.trim())
      .filter((l) => validLabelIds.has(l));

    if (labelIds.length > 0) {
      assignments.set(threadId, labelIds);
    }
  }

  return assignments;
}

export async function extractTaskFromThread(
  _threadId: string,
  _accountId: string,
  messages: DbMessage[],
  selectedText?: string,
): Promise<string> {
  const selected = selectedText?.trim()
    ? `\n\n<selected_text>${selectedText.trim()}</selected_text>\nUse the selected text as the task's primary instruction or evidence.`
    : "";
  // "By Friday" means nothing to a model that does not know the date
  const today = new Date();
  const weekday = today.toLocaleDateString("en-US", { weekday: "long" });
  return callAi(
    `${EXTRACT_TASK_PROMPT}\n\nToday is ${weekday}, ${dayInput(today)}.`,
    formatThreadForPrompt(messages, THREAD_BUDGET) + selected,
  );
}

export async function testConnection(): Promise<boolean> {
  try {
    const provider = await getActiveProvider();
    return await provider.testConnection();
  } catch {
    return false;
  }
}
