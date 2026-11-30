import type { LocalMcpConfig, McpConnection } from "./mcp";
export const mcpConfigKey = (config: LocalMcpConfig) =>
  JSON.stringify([config.command, config.args, config.cwd]);
export type McpCheck = { key: string; status: "passed" | "failed" };
export function mcpStatus(connection: McpConnection, check?: McpCheck) {
  if (connection.needsInstall) return "Требует переустановки";
  if (check?.key === mcpConfigKey(connection.config) && check.status === "failed")
    return "Ошибка подключения";
  if (!connection.catalog || !connection.config.allowedTools.length) return "Требует настройки";
  if (!connection.config.enabled) return "Выключен";
  return "Настроен";
}
