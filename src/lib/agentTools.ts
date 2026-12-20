// Stable entry point for chats and integrations; domain behavior lives in agent modules.
export { runWithTools } from "./agent/loop";
export { toolLabels, obsidianTools } from "./agent/catalog";
export type { ToolCatalog, ToolApproval, ToolPolicy } from "./agent/contracts";
