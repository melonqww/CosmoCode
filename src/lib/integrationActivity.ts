import { t } from "../i18n";
import type { AgentEvent } from "./chatLifecycle";
export function integrationActivity(event: AgentEvent): AgentEvent["integration"] {
  if (event.integration) return event.integration;
  // Older histories may contain complete tool output. Render only their resource metadata.
  if (["read_skill", "find_skills", "create_skill"].includes(event.toolName ?? "")) {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse((event.detail ?? "").split("\n\n")[0]);
    } catch {}
    return {
      kind: "skill",
      operation:
        event.toolName === "read_skill" ? "read" : event.toolName === "create_skill" ? "create" : "search",
      id: typeof args.id === "string" ? args.id : undefined,
      name: typeof args.name === "string" ? args.name : typeof args.id === "string" ? args.id : undefined,
      resource:
        event.toolName === "read_skill"
          ? typeof args.path === "string"
            ? args.path
            : "SKILL.md"
          : undefined,
    };
  }
  if (event.toolName === "find_mcp_tools") return { kind: "mcp", operation: "search" };
  if (event.toolName?.startsWith("mcp_")) {
    const [name, tool] = event.title.split(" · ");
    return { kind: "mcp", operation: "call", name, tool };
  }
}
export function integrationActivityTitle(event: AgentEvent, working: boolean) {
  const info = integrationActivity(event);
  if (!info) return t(event.title);
  if (event.actionState === "denied")
    return t(info.kind === "mcp" ? "Действие MCP отклонено" : "Действие со скиллом отклонено");
  if (working && info.kind === "mcp" && info.operation === "call" && event.actionState === "proposed")
    return t("Подготовка вызова MCP");
  const state =
    event.status === "failed"
      ? "failed"
      : event.status === "interrupted" || (event.status === "running" && !working)
        ? "interrupted"
        : working
          ? "running"
          : "completed";
  const titles: Record<string, Record<string, string>> = {
    "skill:context": { completed: "Скилл передан модели" },
    "skill:read": {
      running: "Чтение скилла",
      completed: "Скилл прочитан",
      failed: "Ошибка чтения скилла",
      interrupted: "Чтение скилла прервано",
    },
    "skill:search": {
      running: "Поиск скиллов",
      completed: "Поиск скиллов завершён",
      failed: "Ошибка поиска скиллов",
      interrupted: "Поиск скиллов прерван",
    },
    "skill:create": {
      running: "Создание скилла",
      completed: "Скилл создан",
      failed: "Ошибка создания скилла",
      interrupted: "Создание скилла прервано",
    },
    "mcp:search": {
      running: "Поиск инструментов MCP",
      completed: "Поиск инструментов MCP завершён",
      failed: "Ошибка поиска MCP",
      interrupted: "Поиск MCP прерван",
    },
    "mcp:start": {
      running: "Запуск MCP-сервера",
      completed: "MCP-сервер запущен",
      failed: "Не удалось запустить MCP-сервер",
      interrupted: "Запуск MCP-сервера прерван",
    },
    "mcp:call": {
      running: "Вызов MCP",
      completed: "Вызов MCP завершён",
      failed: "Ошибка вызова MCP",
      interrupted: "Вызов MCP прерван",
    },
  };
  return t(titles[info.kind + ":" + info.operation]?.[state] ?? event.title);
}
