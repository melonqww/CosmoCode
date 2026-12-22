import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import reviewed from "../../tools/mcp-catalog.json";
import { localSkills, skillsChanged, type Skill } from "./skills";
import { localMcp, type McpProgress } from "./mcp";
import { readPreference, writePreference } from "./workspaceStorage";
import { setAvailableUpdates } from "./catalogNotices";
import { beginTransfer, finishTransfer } from "./transferActivity";
import {InstallCancelled} from "./extensionTransfers";
export type McpEntry = (typeof reviewed)[number] & {
  latestVersion?: string;
  latestIntegrity?: string;
  retiredReason?: string;
};
export type CatalogSources = {
  skills: Skill[];
  mcps: McpEntry[];
  checkedAt: number;
  errors: { id: string; error: string }[];
};
export type UpdateStatus = {
  busy: boolean;
  name: string;
  progress: McpProgress | null;
  errors: { id: string; error: string }[];
  checkedAt: number;
};
export let updateStatus: UpdateStatus = { busy: false, name: "", progress: null, errors: [], checkedAt: 0 };
export let mcpEntries: McpEntry[] = [...reviewed];
let running: Promise<void> | null = null;
let runningForced = false,
  queuedForce: Promise<void> | null = null;
const changed = () => window.dispatchEvent(new Event("cosmocode-catalog-updates"));
function status(next: Partial<UpdateStatus>) {
  updateStatus = { ...updateStatus, ...next };
  changed();
}
// The legacy preference now controls checks only. Package installation always requires a user action.
export const autoUpdates = () => readPreference("cosmocode.catalog-auto-updates.v1", true);
export async function setAutoUpdates(value: boolean) {
  await writePreference("cosmocode.catalog-auto-updates.v1", value);
  changed();
  if (value) void refreshCatalogs();
}
let skillSources: Skill[] = [];
export async function refreshInstalledUpdates() {
  const results = await Promise.allSettled([localMcp.list(), localSkills.list()]);
  const mcps = results[0];
  if (mcps.status === "fulfilled")
    setAvailableUpdates(
      "mcp",
      mcps.value.connections.flatMap(({ config }) => {
        const source = mcpEntries.find((row) => row.id === config.catalogId);
        return source?.latestVersion && source.latestVersion !== (config.version ?? source.version)
          ? [{ id: source.id, version: source.latestVersion }]
          : [];
      }),
    );
  const skills = results[1];
  if (skills.status === "fulfilled")
    setAvailableUpdates(
      "skill",
      (skills.value.updates ?? []).flatMap((id) => {
        const source = skillSources.find((row) => row.id === id);
        return source ? [{ id, version: source.revision }] : [];
      }),
    );
}
export function refreshCatalogs(force = false, cachedOnly = false): Promise<void> {
  if (running) {
    if (!force || runningForced) return running;
    if (!queuedForce)
      queuedForce = running
        .then(() => refreshCatalogs(true))
        .finally(() => {
          queuedForce = null;
        });
    return queuedForce;
  }
  const operation = async () => {
    const transfer = beginTransfer("catalog", "catalog", "Проверка обновлений", "check");
    status({ busy: true, name: "", progress: null, errors: [] });
    try {
      const sources = await invoke<CatalogSources>("catalog_refresh", { force, cachedOnly });
      mcpEntries = sources.mcps;
      skillSources = sources.skills;
      status({ checkedAt: sources.checkedAt, errors: sources.errors });
      await refreshInstalledUpdates();
      skillsChanged();
      if (sources.errors.length)
        finishTransfer(
          transfer,
          "failed",
          t("Не удалось проверить источников: {{count}}. Подробности — в настройках обновлений.", {
            count: sources.errors.length,
          }),
        );
      else finishTransfer(transfer, "completed");
    } catch (error) {
      finishTransfer(transfer, "failed", String(error));
      status({ errors: [...updateStatus.errors, { id: "catalog", error: String(error) }] });
    } finally {
      status({ busy: false, name: "", progress: null });
    }
  };
  runningForced = force;
  running = operation().finally(() => {
    running = null;
    runningForced = false;
  });
  return running;
}
export function startCatalogUpdates() {
  const run = () => void refreshCatalogs(false, !autoUpdates());
  run();
  const installedChanged = () => void refreshInstalledUpdates();
  window.addEventListener("cosmocode-mcp-changed", installedChanged);
  window.addEventListener("cosmocode-skills-changed", installedChanged);
  const timer = window.setInterval(run, 30 * 60000);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("cosmocode-mcp-changed", installedChanged);
    window.removeEventListener("cosmocode-skills-changed", installedChanged);
  };
}
let installing: Promise<void> | null = null;
export function updateInstalledCatalogs() {
  if (installing) return installing;
  installing = (async () => {
    await refreshCatalogs(true);
    status({ busy: true, name: "", progress: null });
    const errors = [...updateStatus.errors];
    const unchecked = new Set(errors.map((item) => item.id));
    try {
      const [mcps, skills] = await Promise.all([localMcp.list(), localSkills.list()]);
      for (const { config } of mcps.connections) {
        const source = mcpEntries.find((source) => source.id === config.catalogId);
        if (unchecked.has("catalog") || (source && unchecked.has(source.id))) continue;
        if (!source?.latestVersion || source.latestVersion === (config.version ?? source.version)) continue;
        status({ name: source.name, progress: null });
        try {
          await localMcp.install(source.id, (progress) => status({ progress }), true);
          window.dispatchEvent(new Event("cosmocode-mcp-changed"));
        } catch (error) {
          if (!(error instanceof InstallCancelled)) errors.push({ id: source.id, error: String(error) });
        }
      }
      for (const id of skills.updates ?? []) {
        if (unchecked.has("catalog") || unchecked.has(id)) continue;
        status({ name: skillSources.find((source) => source.id === id)?.name ?? id, progress: null });
        try {
          await localSkills.install(id, (progress) => status({ progress }), true);
          skillsChanged();
        } catch (error) {
          if (!(error instanceof InstallCancelled)) errors.push({ id, error: String(error) });
        }
      }
    } catch (error) {
      errors.push({ id: "updates", error: String(error) });
    } finally {
      try { await refreshInstalledUpdates(); }
      catch(error) { errors.push({id:"updates",error:String(error)}); }
      finally { status({ busy: false, name: "", progress: null, errors }); }
    }
  })().finally(() => {
    installing = null;
  });
  return installing;
}
