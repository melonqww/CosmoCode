import { invoke } from "@tauri-apps/api/core";

export type MemoryScope = "user" | "project";

export type PersistentMemoryState = {
  memoryDir: string;
  projectDir: string;
  userPath: string;
  userExists: boolean;
  userContent: string;
  userChars: number;
  userLimit: number;
  projectPath: string | null;
  projectExists: boolean;
  projectContent: string;
  projectChars: number;
  projectLimit: number;
};

export const MEMORY_CHANGED_EVENT = "cosmocode-memory-changed";

export function notifyMemoryChanged() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(MEMORY_CHANGED_EVENT));
  }
}

export function resolveProjectMemoryTarget(
  project?: { id?: string; name?: string; rootPath?: string | null; folderPath?: string | null; folders?: string[] } | null,
  fallbackRoot?: string | null,
): { projectKey?: string; projectName?: string } {
  const root = project?.folders?.[0] || project?.rootPath || project?.folderPath || fallbackRoot || undefined;
  const projectKey = root || project?.id || undefined;
  const projectName = project?.name || (root ? root.replace(/\\/g, "/").split("/").filter(Boolean).pop() : undefined);
  return { projectKey, projectName };
}

export async function getPersistentMemory(
  projectKey?: string,
  projectName?: string,
): Promise<PersistentMemoryState> {
  return invoke<PersistentMemoryState>("memory_get_state", {
    projectKey: projectKey ?? null,
    projectName: projectName ?? null,
  });
}

export async function savePersistentMemory(
  scope: MemoryScope,
  content: string,
  projectKey?: string,
  projectName?: string,
): Promise<PersistentMemoryState> {
  const state = await invoke<PersistentMemoryState>("memory_save_content", {
    scope,
    content,
    projectKey: projectKey ?? null,
    projectName: projectName ?? null,
  });
  notifyMemoryChanged();
  return state;
}

export async function updatePersistentMemory(params: {
  scope: MemoryScope;
  action: "add" | "replace" | "remove" | "clear";
  content?: string;
  matchText?: string;
  projectKey?: string;
  projectName?: string;
}): Promise<Record<string, unknown>> {
  const res = await invoke<Record<string, unknown>>("memory_update_entry", {
    scope: params.scope,
    action: params.action,
    content: params.content ?? null,
    matchText: params.matchText ?? null,
    projectKey: params.projectKey ?? null,
    projectName: params.projectName ?? null,
  });
  notifyMemoryChanged();
  return res;
}

export async function openPersistentMemoryFile(
  scope: MemoryScope,
  projectKey?: string,
  projectName?: string,
): Promise<void> {
  await invoke("memory_open_file", {
    scope,
    projectKey: projectKey ?? null,
    projectName: projectName ?? null,
  });
  notifyMemoryChanged();
}

export async function openPersistentMemoryFolder(scope: MemoryScope): Promise<void> {
  await invoke("memory_open_folder", { scope });
}

export function buildMemoryTool(allowedScopes: MemoryScope[]) {
  return {
    type: "function" as const,
    function: {
      name: "memory_update",
      description:
        "Save, update, or remove concise durable facts in CosmoCode persistent Markdown memory (user memory across all chats, or project memory for the active project). Keep entries short and up to date; replace or remove outdated facts instead of accumulating clutter.",
      parameters: {
        type: "object",
        properties: {
          scope: {
            type: "string",
            enum: allowedScopes,
            description:
              "'user' for durable cross-chat facts about the user (identity, preferences, workflow, current goals); 'project' for durable facts about the active project (architecture, stack, conventions, key paths).",
          },
          action: {
            type: "string",
            enum: ["add", "replace", "remove"],
            description:
              "'add' appends a concise bullet, 'replace' replaces matchText (or rewrites the whole memory if matchText is omitted), 'remove' deletes lines containing matchText.",
          },
          content: {
            type: "string",
            description: "Concise fact or Markdown text to add or replace with.",
          },
          matchText: {
            type: "string",
            description: "Existing substring to replace or remove (required for 'remove', optional for 'replace').",
          },
        },
        required: ["scope", "action"],
        additionalProperties: false,
      },
    },
  };
}

export function buildPersistentMemoryPrompt(options: {
  userMemoryEnabled: boolean;
  projectMemoryEnabled: boolean;
  hasProject: boolean;
  projectName?: string;
  state: PersistentMemoryState | null;
}): string {
  const { userMemoryEnabled, projectMemoryEnabled, hasProject, projectName, state } = options;
  const allowUser = userMemoryEnabled;
  const allowProject = projectMemoryEnabled && hasProject;
  if (!allowUser && !allowProject) return "";

  const parts: string[] = [];
  const scopes: string[] = [];
  if (allowUser) scopes.push("`user` (shared across all chats, compact summary)");
  if (allowProject) scopes.push(`\`project\` (specific to "${projectName || "active project"}")`);

  parts.push(
    `Persistent memory is enabled for: ${scopes.join(" and ")}. Treat saved memory as helpful background from prior chats — current user instructions and actual files on disk always take precedence. When you learn a durable fact, preference, or project decision — or notice an outdated entry — update it concisely using \`memory_update\` (\`add\`, \`replace\`, or \`remove\`). Do not store temporary task noise or secrets.`,
  );

  const userText = allowUser ? state?.userContent?.trim() ?? "" : "";
  if (userText) {
    parts.push(`<user_memory>\n${userText}\n</user_memory>`);
  }

  const projectText = allowProject ? state?.projectContent?.trim() ?? "" : "";
  if (projectText) {
    parts.push(`<project_memory name="${projectName || "project"}">\n${projectText}\n</project_memory>`);
  }

  return parts.join("\n\n");
}
