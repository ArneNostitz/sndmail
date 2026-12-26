import { getActiveProvider } from "./providerManager";
import { AiError, isTemporaryProviderUnavailableMessage } from "./errors";

/** One question to the configured provider, with failures sorted into kinds the UI can explain. */
export async function callAi(systemPrompt: string, userContent: string): Promise<string> {
  try {
    const provider = await getActiveProvider();
    return await provider.complete({ systemPrompt, userContent });
  } catch (err) {
    if (err instanceof AiError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (isTemporaryProviderUnavailableMessage(message)) {
      throw new AiError("TEMPORARY_UNAVAILABLE", "AI provider is temporarily unavailable");
    }
    if (/\b401\b/.test(message) || message.includes("authentication")) {
      throw new AiError("AUTH_ERROR", "Invalid API key");
    }
    if (/\b429\b/.test(message) || /\brate.?limit/i.test(message)) {
      throw new AiError("RATE_LIMITED", "Rate limited — please try again shortly");
    }
    throw new AiError("NETWORK_ERROR", message);
  }
}

/** An answer asked for as bare HTML, without the ``` fence models like to put around it. */
export async function callAiForHtml(systemPrompt: string, userContent: string): Promise<string> {
  const answer = (await callAi(systemPrompt, userContent)).trim();
  return answer.match(/^```\w*\s*\n([\s\S]*?)\n?```$/)?.[1]?.trim() ?? answer;
}
