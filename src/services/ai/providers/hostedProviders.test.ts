import { beforeEach, describe, expect, it, vi } from "vitest";

const claudeCreate = vi.fn();
const openaiCreate = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn(function () { return { messages: { create: claudeCreate } }; }),
}));
vi.mock("openai", () => ({
  default: vi.fn(function () { return { chat: { completions: { create: openaiCreate } } }; }),
}));

import { createClaudeProvider } from "./claudeProvider";
import { createOpenAIProvider } from "./openaiProvider";

const request = { systemPrompt: "sys", userContent: "hi" };

describe("claudeProvider", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the answer past a thinking block and leaves room for both", async () => {
    claudeCreate.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hello" }],
    });
    expect(await createClaudeProvider("k", "claude-sonnet-5-6").complete(request)).toBe("Hello");
    expect(claudeCreate.mock.calls[0]![0].max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it("says so when the model declines or runs out of room", async () => {
    const provider = createClaudeProvider("k", "claude-sonnet-5-6");
    claudeCreate.mockResolvedValueOnce({ stop_reason: "refusal", content: [] });
    await expect(provider.complete(request)).rejects.toMatchObject({ code: "REFUSED" });
    claudeCreate.mockResolvedValueOnce({ stop_reason: "max_tokens", content: [] });
    await expect(provider.complete(request)).rejects.toMatchObject({ code: "TRUNCATED" });
  });
});

describe("openaiProvider", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the token limit current models accept", async () => {
    openaiCreate.mockResolvedValue({ choices: [{ message: { content: "Hello" } }] });
    expect(await createOpenAIProvider("k", "gpt-6-luna").complete(request)).toBe("Hello");
    const sent = openaiCreate.mock.calls[0]![0];
    expect(sent.max_completion_tokens).toBeGreaterThanOrEqual(4096);
    expect(sent).not.toHaveProperty("max_tokens");
  });

  it("says so when the model runs out of room", async () => {
    openaiCreate.mockResolvedValue({ choices: [{ finish_reason: "length", message: { content: "" } }] });
    await expect(createOpenAIProvider("k", "gpt-6-luna").complete(request))
      .rejects.toMatchObject({ code: "TRUNCATED" });
  });
});
