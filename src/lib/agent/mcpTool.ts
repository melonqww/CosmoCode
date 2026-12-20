import { Channel, invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import type { AgentEvent } from "../chatLifecycle";
import type { McpEntry } from "../mcpAgent";
import type { ToolExecutionContext } from "./contracts";

// An uncertain external action cannot be automatically retried by another loop pass.
export async function executeMcpTool(context: ToolExecutionContext & { entry: McpEntry; mcpUncertain: Set<string> }): Promise<string> {
  const { options, name, args, event, guard, onAttempt, onFailure, entry, mcpUncertain } = context;
  let output: string;
  if (mcpUncertain.has(name)) {
    onFailure("uncertain");
    throw Error("Результат прошлого вызова MCP неизвестен. Не повторяй действие автоматически.");
  }
  const policy = await invoke<{ requiresApproval: boolean }>("mcp_agent_policy", {
    requestId: options.requestId,
  });
  guard.begin(name, args);
  onAttempt();
  const requiresApproval = policy.requiresApproval || options.repeatedAction?.(name, args) === true;
  const approved =
    !requiresApproval ||
    (await options.approve({
      name: entry.serverName + " · " + entry.name,
      args,
      reason: t("Действие через сторонний локальный MCP. Проверьте параметры перед выполнением."),
    }));
  if (options.canceled()) throw Error("Генерация остановлена");
  if (!approved) {
    guard.deny(name, args);
    event.actionState = "denied";
    event.status = "failed";
    output = JSON.stringify({
      error: "User refused. Do not repeat the action or bypass the refusal.",
      executed: false,
    });
  } else {
    event.actionState = "executing";
    options.onActivity({ ...event });
    let starting: AgentEvent | undefined,
      callFinished = false;
    const onEvent = new Channel<{ phase: string }>();
    onEvent.onmessage = (progress) => {
      if (callFinished) return;
      if (progress.phase === "starting" && !starting) {
        starting = {
          id: crypto.randomUUID(),
          kind: "tool",
          title: "Запуск MCP-сервера",
          toolName: "mcp_server_start",
          integration: {
            kind: "mcp",
            operation: "start",
            id: entry.serverId,
            name: entry.serverName,
          },
          status: "running",
          actionState: "executing",
          startedAt: Date.now(),
        };
        options.onActivity({ ...starting });
      }
      if (progress.phase === "connected" && starting) {
        starting.status = "completed";
        starting.actionState = "verified";
        starting.finishedAt = Date.now();
        options.onActivity({ ...starting });
      }
    };
    try {
      const result = await invoke<Record<string, unknown>>("mcp_agent_call", {
        requestId: options.requestId,
        id: entry.serverId,
        name: entry.name,
        args,
        approved,
        onEvent,
      });
      guard.complete(name, args, result);
      const failed = result.isError === true || result.error != null;
      if (failed) {
        mcpUncertain.add(name);
        onFailure("uncertain");
      }
      event.actionState = failed ? "failed" : "verified";
      event.status = failed ? "failed" : "completed";
      event.evidence = {
        status: failed ? "failed" : "verified",
        reason: "MCP returned a result; external changes were not independently inspected",
      };
      output = JSON.stringify({ ...result, sourceMcp: entry.serverName });
    } catch (error) {
      mcpUncertain.add(name);
      onFailure("uncertain");
      throw error;
    } finally {
      callFinished = true;
      if (starting?.status === "running") {
        starting.status = options.canceled() ? "interrupted" : "failed";
        starting.actionState = options.canceled() ? "interrupted" : "failed";
        starting.finishedAt = Date.now();
        options.onActivity({ ...starting });
      }
    }
  }
  return output;
}
