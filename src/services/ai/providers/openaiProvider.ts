import OpenAI from "openai";
import { AiError } from "../errors";
import { DEFAULT_MAX_TOKENS, type AiProviderClient, type AiCompletionRequest } from "../types";
import { createProviderFactory } from "../providerFactory";

const factory = createProviderFactory(
  (apiKey) => new OpenAI({ apiKey, dangerouslyAllowBrowser: true }),
);

export function createOpenAIProvider(apiKey: string, model: string): AiProviderClient {
  const client = factory.getClient(apiKey);

  return {
    async complete(req: AiCompletionRequest): Promise<string> {
      const response = await client.chat.completions.create({
        model,
        max_completion_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: [
          { role: "system", content: req.systemPrompt },
          { role: "user", content: req.userContent },
        ],
      });

      const choice = response.choices[0];
      const text = choice?.message?.content ?? "";
      if (!text && choice?.message?.refusal) {
        throw new AiError("REFUSED", "The AI declined to answer this request");
      }
      if (!text && choice?.finish_reason === "length") {
        throw new AiError("TRUNCATED", "The AI ran out of room before it could answer");
      }
      return text;
    },

    async testConnection(): Promise<boolean> {
      try {
        await client.chat.completions.create({
          model,
          max_completion_tokens: 1024,
          messages: [{ role: "user", content: "Say hi" }],
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function clearOpenAIProvider(): void {
  factory.clear();
}
