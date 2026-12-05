import { invoke, Channel } from "@tauri-apps/api/core";
import {runExtensionInstall,cancelExtensionResource} from "./extensionTransfers";
export type McpProgress = { phase: string; downloadedBytes: number; totalBytes: number; file?: string };
export type LocalMcpConfig = {
  id: string;
  catalogId?: string | null;
  version?: string | null;
  name: string;
  description: string;
  command: string;
  args: string[];
  cwd: string | null;
  enabled: boolean;
  allowedTools: string[];
};
export type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> };
export type McpCatalog = { transport: "stdio"; tools: McpTool[]; checkedAt: string };
export type McpConnection = { config: LocalMcpConfig; catalog: McpCatalog | null; needsInstall?: boolean };
export type GithubMcpInspectResult = {
  repository: string;
  author: string;
  branch: string;
  revision: string;
  license: string;
  stars: number;
  suggestedId: string;
  name: string;
  description: string;
  kind: string;
  packageName: string;
  command: string;
  args: string[];
  preview: string;
  riskLevel: "clean" | "caution" | "warning";
  warnings: string[];
};
export const localMcp = {
  inspectGithub: (url: string) => invoke<GithubMcpInspectResult>("mcp_inspect_github", { url }),
  blenderAddon: () => invoke<void>("mcp_open_blender_addon"),
  install: (id: string, onProgress: (event: McpProgress) => void = () => {}, update = false) => runExtensionInstall({
    kind:"mcp",id,name:id,operation:update?"update":"install",onProgress,
    execute:(progress)=>{const channel=new Channel<McpProgress>();channel.onmessage=progress;return invoke<LocalMcpConfig>("mcp_install_package",{id,update,onEvent:channel});},
    stop:()=>invoke<void>("mcp_stop",{id:"install-"+id}),
  }),
  uninstall: (id: string) => invoke<void>("mcp_uninstall_package", { id }),
  secret: (id: string, secret: string) => invoke<void>("mcp_set_secret", { id, secret }),
  list: async () => {
    const result = await invoke<{ version: 1; connections: McpConnection[] }>("mcp_list");
    return {
      ...result,
      connections: result.connections.map((item) => ({
        ...item,
        config: { ...item.config, description: item.config.description ?? "" },
      })),
    };
  },
  save: (config: LocalMcpConfig, catalog: McpCatalog | null = null) =>
    invoke<void>("mcp_save", { config, catalog }),
  remove: (id: string) => invoke<void>("mcp_remove", { id }),
  inspect: (id: string) => invoke<McpCatalog>("mcp_inspect", { id }),
  probe: (config: LocalMcpConfig) => invoke<McpCatalog>("mcp_probe", { config }),
  runtime: () => invoke<{ node: string; filesystem: string }>("mcp_runtime"),
  call: (id: string, name: string, args: Record<string, unknown>) =>
    invoke<Record<string, unknown>>("mcp_call", { id, name, args }),
  stop: (id: string | null = null) => id?.startsWith("install-") ? cancelExtensionResource("mcp",id.slice(8),()=>invoke<void>("mcp_stop",{id})) : invoke<void>("mcp_stop", { id }),
};
