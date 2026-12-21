import { fitConversationContext } from "../contextBudget";
import { outputBudget } from "../inference/budget";

type ConversationContext = Parameters<typeof fitConversationContext>[0];
export type ChatContextInput = Omit<ConversationContext, "fragments" | "outputTokens" | "query"> &
  Partial<Pick<ConversationContext, "fragments" | "outputTokens" | "query">>;

// All chat surfaces use the same historical-summary boundary and bounded working history.
// Callers retain ownership of vault/project scope, source recovery and resume checkpoints.
export function prepareChatContext(options: ChatContextInput) {
  return fitConversationContext({
    ...options,
    outputTokens: options.outputTokens ?? outputBudget(options.limit, options.model),
    query: options.query ?? "",
    fragments: options.fragments ?? [],
  });
}
