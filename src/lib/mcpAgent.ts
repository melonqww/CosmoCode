import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import type { ToolDefinition } from "./taskTools";
import type { McpCatalog } from "./mcp";
export type McpEntry = {
  serverId: string;
  serverName: string;
  serverDescription: string;
  name: string;
  description: string;
};
export const mcpSearchTool: ToolDefinition = {
  type: "function",
  function: {
    name: "find_mcp_tools",
    description:
      "Find enabled local MCP capabilities when a task needs an external application or integration. Search by application name and operation. Returns short tool names; use request_tools to enable selected names. Does not start a server or execute an operation.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", minLength: 1, maxLength: 240 } },
      required: ["query"],
      additionalProperties: false,
    },
  },
};
function hash(value: string) {
  let h = 2166136261;
  for (const c of value) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(16);
}
export function mcpFunctionName(entry: McpEntry) {
  return "mcp_" + hash(entry.serverId) + "_" + hash(entry.name);
}
export async function mcpIndex() {
  return invoke<McpEntry[]>("mcp_index");
}
export function findMcpEntries(entries: McpEntry[], query: string) {
  const terms = query.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return entries
    .map((entry) => {
      const server = (entry.serverName + " " + entry.serverDescription).toLocaleLowerCase(),
        tool = (entry.name + " " + entry.description).toLocaleLowerCase();
      return {
        entry,
        score: terms.reduce(
          (score, term) => score + (tool.includes(term) ? 3 : 0) + (server.includes(term) ? 1 : 0),
          0,
        ),
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ entry }) => entry);
}
export async function mcpDefinition(entry: McpEntry): Promise<ToolDefinition> {
  const catalog = await invoke<McpCatalog>("mcp_catalog", { id: entry.serverId });
  const tool = catalog.tools.find((tool) => tool.name === entry.name);
  if (!tool) throw Error(t("Инструмент MCP отключён или отсутствует в каталоге"));
  return {
    type: "function",
    function: {
      name: mcpFunctionName(entry),
      description: entry.serverName + ": " + (tool.description ?? tool.name),
      parameters: tool.inputSchema,
    },
  };
}
