import type { AgentEvent } from "../chatLifecycle";

const bookkeeping = new Set(["request_tools", "find_skills", "find_mcp_tools", "update_plan", "ask_user", "wait_for_user"]);

/** Bound repeated context failures, without limiting productive long-running tasks. */
export class ContextRecoveryGuard {
  private readonly seen = new Set<string>();
  private stalled = 0;

  constructor(initial: readonly AgentEvent[] = []) { this.observe(initial); }

  private observe(events: readonly AgentEvent[]): boolean {
    let progressed = false;
    for (const event of events) {
      if (!event.toolName || bookkeeping.has(event.toolName) || event.status !== "completed" || event.actionState !== "verified") continue;
      // Ignore changing event IDs/timestamps: replaying the same verified result is not progress.
      const key = JSON.stringify([event.toolName, event.filePath, event.detail, event.output, event.artifact?.id]);
      if (!this.seen.has(key)) { this.seen.add(key); progressed = true; }
    }
    return progressed;
  }

  canRecover(events: readonly AgentEvent[]): boolean {
    this.stalled = this.observe(events) ? 0 : this.stalled + 1;
    return this.stalled < 3;
  }
}

/** Semantic compaction can advance only prior-history coverage. Do not repeatedly
 * ask a model to rewrite the same boundary or summarize an active tool journal. */
export class HistoryCompactionGate {
  private readonly attempted = new Set<number>();
  claim(historyStart: number, previousLength: number, hasSummary: boolean): boolean {
    if (this.attempted.has(historyStart) || (historyStart >= previousLength && !hasSummary)) return false;
    this.attempted.add(historyStart);
    return true;
  }
  accepts(beforeStart: number, beforeTokens: number, afterStart: number, afterTokens: number): boolean {
    return afterStart > beforeStart || afterTokens < beforeTokens;
  }
}
