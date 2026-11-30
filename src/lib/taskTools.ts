import type { ToolCatalog } from "./agentTools";
import { modelBillions, modelDisplayName } from "./modelCatalog";
export type ToolDefinition = {
  type: "function";
  function: { name: string; description?: string; parameters: unknown };
};
export type ModelCapabilityTier = "api" | "large" | "compact";
export type ModelToolProfile = {
  name: string;
  tier: ModelCapabilityTier;
  batch: number;
  actions: number;
  descriptionChars: number;
  shortInstructions?: boolean;
};
export function usesShortInstructions(model: string): boolean {
  const size = modelBillions(model);
  return !model.startsWith("api:") && size > 0 && size < 4;
}
export function modelCapabilityTier(model: string): ModelCapabilityTier {
  if (model.startsWith("api:")) return "api";
  if (modelBillions(model) >= 14 || modelBillions(model) === 0) return "large";
  return "compact";
}
/** Only self-contained greetings and identity questions; never classify a work request here. */
export function isPlainConversation(query: string) {
  return /^(?:привет(?:ствую)?|здравствуй(?:те)?|добрый (?:день|вечер)|доброе утро|спасибо|благодарю|какая ты модель|что ты за модель|как(?:ая|ую) модель (?:ты используешь|используешь)|кто ты|hello|hi|thanks|thank you|what model are you|which model are you|who are you)[\s.!?]*$/iu.test(
    query.trim(),
  );
}
export function toolProfile(profile: string): ModelToolProfile {
  const tier = modelCapabilityTier(profile),
    size = modelBillions(profile),
    name = modelDisplayName(profile);
  if (tier === "api") return { name, tier, batch: 8, actions: 96, descriptionChars: 1400 };
  if (usesShortInstructions(profile)) return { name, tier, batch: 2, actions: 24, descriptionChars: 360, shortInstructions: true };
  if (size > 0 && size <= 4) return { name, tier, batch: 2, actions: 24, descriptionChars: 360 };
  if (size >= 27) return { name, tier, batch: 6, actions: 72, descriptionChars: 900 };
  if (size >= 14) return { name, tier, batch: 4, actions: 56, descriptionChars: 680 };
  return { name, tier, batch: 3, actions: 40, descriptionChars: 520 };
}
export function definitions(catalog: ToolCatalog): ToolDefinition[] {
  return catalog.tools.filter(
    (tool): tool is ToolDefinition =>
      !!tool &&
      typeof tool === "object" &&
      typeof (tool as ToolDefinition).function?.name === "string" &&
      !!(tool as ToolDefinition).function?.parameters,
  );
}
export function selectTaskTools(
  catalog: ToolCatalog,
  _query: string,
  hasSources = false,
  _tier: ModelCapabilityTier = "compact",
) {
  const available = definitions(catalog);
  // Stable capabilities, independent of wording/language. Tool availability is
  // not permission to execute: native policy and planning catalogs still apply.
  const core = new Set([
    "list_directory", "read_text_file", "write_file", "edit_file", "create_directory",
    "code_search", "run_command", "web_search", "read_web_page",
  ]);
  // With attached source material keep the initial catalog focused on answering
  // from it. Saving a note remains discoverable and directly callable either way.
  if (!hasSources) {
    core.add("list_note_folders");
    core.add("create_personal_note");
  }
  return available.filter(tool => core.has(tool.function.name));
}
const capabilityGroups: Record<string, readonly string[]> = {
  project_files: ["read_text_file", "read_multiple_files", "list_directory", "get_file_info", "search_files", "code_search", "write_file", "edit_file", "create_directory", "delete_path"],
  development: ["run_command", "process_session", "apply_patch", "code_intelligence"],
  documents: ["create_document", "edit_document", "read_document"],
  web: ["web_search", "news_search", "image_search", "read_web_page"],
  personal_notes: ["list_note_folders", "create_personal_note"],
  obsidian: ["obsidian_list_notes", "obsidian_search_notes", "obsidian_read_note", "obsidian_write_note", "obsidian_append_note", "obsidian_create_folder", "obsidian_attach_image"],
  skills: ["find_skills", "read_skill", "create_skill"],
  visuals: ["create_visual"],
  plans: ["update_plan"],
  integrations: ["find_mcp_tools"],
};
export function capabilityToolNames(groups: string[], available: Iterable<string>) {
  const enabled = new Set(available);
  return [...new Set(groups.flatMap(group => capabilityGroups[group] ?? []))].filter(name => enabled.has(name));
}
export function discoveryTool(catalog: ToolCatalog): ToolDefinition {
  const available = definitions(catalog);
  const groups = Object.keys(capabilityGroups).filter(group => capabilityToolNames([group], available.map(tool => tool.function.name)).length);
  return {
    type: "function",
    function: {
      name: "request_tools",
      description:
        'Enable only the capability needed for the user request, e.g. groups:["documents"] for Word/PDF/PPTX. personal_notes saves built-in notes; obsidian uses the separate vault. Questions about supplied text need no saving tool. This only loads schemas; no action or extra permission.',
      parameters: {
        type: "object",
        properties: {
          groups: {
            type: "array",
            description: "Choose the relevant task capability, not every group. documents=downloadable Word/PDF/PPTX, visuals=inline charts/tables, personal_notes=built-in saved notes, obsidian=separate knowledge vault.",
            items: { type: "string", enum: groups },
            minItems: 1,
            maxItems: 3,
          },
          names: {
            type: "array",
            items: { type: "string", enum: available.map((t) => t.function.name) },
            minItems: 1,
            maxItems: 8,
          },
        },
        anyOf: [{ required: ["names"] }, { required: ["groups"] }],
        additionalProperties: false,
      },
    },
  };
}
export function compactDefinitions(tools: ToolDefinition[], profile: ModelToolProfile) {
  return tools.map((tool) => ({
    ...tool,
    function: {
      ...tool.function,
      description: tool.function.description?.slice(0, profile.descriptionChars),
    },
  }));
}
export function reliabilityInstruction(profile: ModelToolProfile) {
  if (profile.shortInstructions) return "\nUse only tools needed for the request, at most " + profile.batch + " per batch. request_tools loads missing capabilities; it grants no permission. Read-only requests forbid edits. After refusal, stop. After an uncertain write, read its result before retrying. Fix errors; do not repeat blocked calls. Once the requested result is verified, answer and stop. Report unfinished work honestly. Use update_plan only when the task needs a plan.";
  return (
    "\nTool workflow (" +
    profile.name +
    "): at most " +
    profile.batch +
    " calls per batch. Use only needed tools; request_tools enables additional available schemas without granting permission. Read-only requests never authorize edits. A refusal is final; do not repeat unknown effects. Report only actual verified results and real test exits. For a simple task act directly, with no unsolicited execution plan; use update_plan for complex work when needed. If blocked or out of budget, state completed work and the concrete remainder honestly."
  );
}
