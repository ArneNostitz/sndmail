import Anthropic from "@anthropic-ai/sdk";
import { AiError } from "../errors";
import { DEFAULT_MAX_TOKENS, type AiProviderClient, type AiCompletionRequest } from "../types";
import { createProviderFactory } from "../providerFactory";

const factory = createProviderFactory(
  (apiKey) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true }),
);

export function createClaudeProvider(apiKey: string, model: string): AiProviderClient {
  const client = factory.getClient(apiKey);

  return {
    async complete(req: AiCompletionRequest): Promise<string> {
      const response = await client.messages.create({
        model,
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: req.systemPrompt,
        messages: [{ role: "user", content: req.userContent }],
      });

      if (response.stop_reason === "refusal") {
        throw new AiError("REFUSED", "The AI declined to answer this request");
      }
      const text = response.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      if (!text && response.stop_reason === "max_tokens") {
        throw new AiError("TRUNCATED", "The AI ran out of room before it could answer");
      }
      return text;
    },

    async testConnection(): Promise<boolean> {
      try {
        await client.messages.create({
          model,
          max_tokens: 1024,
          messages: [{ role: "user", content: "Say hi" }],
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function clearClaudeProvider(): void {
  factory.clear();
}
