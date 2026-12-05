export const GOAL_COMPLETE_MARKER = "[GOAL_COMPLETE]";
export const GOAL_BLOCKED_MARKER = "[GOAL_BLOCKED]";

export function parseGoalCommand(text: string): { isGoal: boolean; objective: string } {
  const trimmed = text.trim();
  const match = trimmed.match(/^\/goal(?:\s+([\s\S]*))?$/i);
  if (!match) return { isGoal: false, objective: text };
  return { isGoal: true, objective: (match[1] ?? "").trim() };
}

export function hasGoalComplete(text: string): boolean {
  return /\[GOAL_COMPLETE\]/i.test(text);
}

export function hasGoalBlocked(text: string): boolean {
  return /\[GOAL_BLOCKED(?::[^\]]*)?\]/i.test(text);
}

export function stripGoalMarkers(text: string): string {
  return text
    .replace(/\s*\[GOAL_COMPLETE\]\s*/gi, "\n")
    .replace(/\s*\[GOAL_BLOCKED(?::[^\]]*)?\]\s*/gi, "\n")
    .trim();
}

export const GOAL_MODE_SYSTEM_INSTRUCTION = [
  "## Autonomous Goal Mode (/goal)",
  "You are running in autonomous Goal / Marathon Mode. The user wants you to complete the entire objective end-to-end without stopping early, regardless of how many steps, tool calls, or context compactions it takes.",
  "- Break the objective into clear stages (use update_plan if the task has multiple steps) and execute them methodically until every requirement is actually built and verified.",
  "- Verify every created or modified file by reading it back or running tests/checks. Never assume an edit worked without verification.",
  "- Do NOT stop mid-way to summarize partial progress or ask 'should I continue?'. Keep calling tools until the full objective is done.",
  "- Only when EVERY requirement is complete and verified, write your final concise summary and end it with the exact marker `[GOAL_COMPLETE]` on the last line.",
  "- If you hit a genuine external blocker that cannot be resolved without the user (for example, a refused permission or missing external credentials), explain the blocker clearly and end with `[GOAL_BLOCKED]`.",
].join("\n");

export const GOAL_CONTINUATION_NUDGE =
  "Goal Mode is still active and you have not ended with [GOAL_COMPLETE] or [GOAL_BLOCKED] (or plan steps remain open). Do not stop mid-way. Review what remains against the original goal, continue executing tools to finish and verify every requirement, and end your final verified summary with [GOAL_COMPLETE] (or [GOAL_BLOCKED] if genuinely blocked).";
