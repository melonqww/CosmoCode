import type { SavedMessage } from "../localInference";

export type MemoryVersion = {
  id: string;
  createdAt: number;
  model: string;
  compactionModel?: string;
  usedFallback?: boolean;
  summary: string;
  historyStart: number;
  sourceMessageIds: string[];
  deltaMessageIds?: string[];
  coverageEnd?: number;
  protectedEntryIds?: string[];
  generationCalls?: number;
  previousVersionId?: string;
  summaryTokens: number;
  retainedTokens: number;
};
export type MemorySource = SavedMessage & { id?: string };
