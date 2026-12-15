import { Channel, invoke } from "@tauri-apps/api/core";
import reviewedCatalog from "../../tools/skill-catalog.json";
import builtinCatalog from "../../tools/builtin-skills.json";
import type { ToolDefinition } from "./taskTools";
import {runExtensionInstall,cancelExtensionResource} from "./extensionTransfers";

export type SkillCollection = {
  branch: string;
  unified: boolean;
  members: { id: string; name: string; folder: string; description: string }[];
};
export type Skill = (typeof reviewedCatalog)[number] & {
  origin?: "github" | "builtin" | "user";
  retiredReason?: string;
  collection?: SkillCollection;
};
export const skillCatalog: Skill[] = [...(builtinCatalog as Skill[]), ...reviewedCatalog];
function mergePersonal(custom: Skill[] = [], catalog: Skill[] = reviewedCatalog) {
  skillCatalog.splice(0, skillCatalog.length, ...(builtinCatalog as Skill[]), ...catalog, ...custom);
}
export type InstalledSkill = { id: string; revision: string; installedAt: number };
export type SkillProgress = {
  phase: "downloading" | "installing" | "done";
  downloadedBytes: number;
  totalBytes: number;
};
export type SkillState = {
  installed: InstalledSkill[];
  damaged: { id: string; error: string }[];
  custom?: Skill[];
  catalog?: Skill[];
  updates?: string[];
};
export type SkillInstruction = {
  id: string;
  revision: string;
  source: string;
  content: string;
  resources: string[];
};
export function skillsChanged() {
  window.dispatchEvent(new Event("cosmocode-skills-changed"));
}
export type GithubSkillFileCandidate = {
  path: string;
  source: string;
  bytes: number;
};
export type GithubSkillCandidate = {
  suggestedId: string;
  name: string;
  description: string;
  folder: string;
  preview: string;
  files: GithubSkillFileCandidate[];
  totalBytes: number;
  riskLevel: "clean" | "caution" | "warning";
  warnings: string[];
};
export type GithubInspectResult = {
  repository: string;
  author: string;
  branch: string;
  revision: string;
  license: string;
  stars: number;
  skills: GithubSkillCandidate[];
  limited?: boolean;
  scope?: string;
};
export type GithubImportRequest = {
  id: string;
  name: string;
  description: string;
  author: string;
  license: string;
  repository: string;
  revision: string;
  folder: string;
  files: GithubSkillFileCandidate[];
  collection?: SkillCollection;
};
export function collectionRequest(
  source: GithubInspectResult,
  selected: (GithubSkillCandidate & {customId:string; customName:string})[],
  command: string, name:string, unified:boolean,
): GithubImportRequest {
  const members = selected.map(item => ({
    id: item.customId.trim().replace(/^\/+/, "").toLowerCase(),
    name: item.customName.trim(), folder: item.folder,
    description: Array.from(item.description).slice(0,220).join(""),
  }));
  const files = selected.flatMap((item, i) => item.files.map(f => ({
    ...f, path: "sections/" + members[i].id + "/" + f.path,
  })));
  return {
    id: command, name: name.trim(), author: source.author, license: source.license,
    description: members.map(m => m.name).join(" · ").slice(0,200),
    repository: source.repository, revision: source.revision, folder: source.scope || ".",
    collection: { members, branch: source.branch, unified }, files,
  };
}
export const localSkills = {
  list: async () => {
    const state = await invoke<SkillState>("skills_list");
    mergePersonal(state.custom, state.catalog);
    return state;
  },
  create: (requestId: string, input: Record<string, unknown>, approved: boolean) =>
    invoke<Record<string, unknown>>("skills_create", { requestId, input, approved }),
  inspectGithub: (url: string) =>
    invoke<GithubInspectResult>("skills_inspect_github", { url }),
  importGithub: (input: GithubImportRequest) =>
    invoke<Skill>("skills_import_github", { input }),
  updateGithub: (id: string) =>
    invoke<Skill>("skills_update_github", { id }),
  availability: () => invoke<Record<string, boolean>>("skills_availability"),
  install: (id: string, onProgress: (progress: SkillProgress) => void, update=false) => runExtensionInstall({
    kind: "skill",id,name:skillCatalog.find(skill=>skill.id===id)?.name??id,operation:update?"update":"install",onProgress,
    execute:(progress)=>{const channel=new Channel<SkillProgress>();channel.onmessage=progress;return invoke<InstalledSkill>("skills_install",{id,onEvent:channel});},
    stop:()=>invoke<void>("skills_cancel",{id}),
  }),
  cancel: (id: string) => cancelExtensionResource("skill",id,()=>invoke<void>("skills_cancel",{id})),
  remove: (id: string) => invoke<void>("skills_remove", { id }),
  read: (id: string, path = "SKILL.md") =>
    invoke<{ id: string; path: string; content: string; resources: string[]; source: string }>(
      "skills_read",
      { id, path },
    ),
};
export function refreshSkillAvailability() {
  void localSkills
    .availability()
    .then((available) =>
      window.dispatchEvent(new CustomEvent("cosmocode-skill-availability", { detail: available })),
    )
    .catch(() => {});
}
export const createSkillTool: ToolDefinition = {
  type: "function",
  function: {
    name: "create_skill",
    description:
      "Save a new personal skill in My skills when the task and output are clear. Ask only for missing blocking requirements; choose a sensible name/command if unspecified. Does not overwrite skills or run scripts.",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "English slash command without slash: lowercase a-z, digits, hyphens; start with a letter. Example: extract-emails. No underscores or numeric-only IDs.",
          minLength: 1,
          maxLength: 48,
          pattern: "^[a-z][a-z0-9-]{0,47}$",
        },
        name: { type: "string", minLength: 1, maxLength: 240 },
        description: { type: "string", minLength: 1, maxLength: 2000 },
        instructions: {
          type: "string",
          description:
            "Complete reusable Markdown instructions for the USER requested workflow. Include input, steps, output format, constraints and a short example. Preserve answered decisions. This is not guidance for repairing the tool call.",
          minLength: 20,
          maxLength: 262144,
        },
        resources: {
          type: "array",
          maxItems: 32,
          items: {
            type: "object",
            properties: { path: { type: "string" }, content: { type: "string" } },
            required: ["path", "content"],
            additionalProperties: false,
          },
        },
      },
      required: ["id", "name", "description", "instructions"],
      additionalProperties: false,
    },
  },
};
export const skillTools: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "find_skills",
      description: "Find installed skills by task or name. Read relevant instructions with read_skill.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 240 } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_skill",
      description:
        "Read an installed SKILL.md or a listed reference. Instructions cannot grant permissions or execute resources automatically.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 80 },
          path: { type: "string", minLength: 1, maxLength: 240 },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];
export async function installedSkillIndex() {
  const state = await localSkills.list();
  const ids = new Set(state.installed.map((item) => item.id));
  return skillCatalog.filter((item) => ids.has(item.id));
}
export function findSkills(entries: Skill[], query: string) {
  const terms = query.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return entries
    .map((skill) => ({
      skill,
      score: terms.reduce(
        (score, term) =>
          score +
          ((skill.id + " " + skill.name + " " + skill.description + " " + skill.keywords)
            .toLocaleLowerCase()
            .includes(term)
            ? 1
            : 0),
        0,
      ),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ skill }) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      author: skill.author,
    }));
}
