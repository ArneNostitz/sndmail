const RECIPIENTS = {
  claude: "Anthropic",
  openai: "OpenAI",
  gemini: "Google",
} as const;

/**
 * Apple requires explicit permission before personal data goes to a third-party
 * AI (App Review guideline 5.1.2). Asked when a key is saved, because without a
 * key nothing can be sent.
 */
export async function confirmAiSharing(provider: string): Promise<boolean> {
  const recipient = RECIPIENTS[provider as keyof typeof RECIPIENTS];
  if (!recipient) return true;
  const { confirm } = await import("@tauri-apps/plugin-dialog");
  return confirm(
    `AI features send the text of the emails they work on to ${recipient}, under your own account there. `
      + "Automatic features you turn on do this without asking again. You can turn AI off in Settings at any time.",
    { title: `Share emails with ${recipient}?`, kind: "info", okLabel: "Allow", cancelLabel: "Don't Allow" },
  );
}
