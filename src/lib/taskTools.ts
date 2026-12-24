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
  imageCompact?: boolean;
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
function baseToolProfile(profile: string): ModelToolProfile {
  const tier = modelCapabilityTier(profile),
    size = modelBillions(profile),
    name = modelDisplayName(profile);
  if (tier === "api") return { name, tier, batch: 8, actions: 96, descriptionChars: 1400 };
  if (usesShortInstructions(profile)) return { name, tier, batch: 2, actions: 24, descriptionChars: 360, shortInstructions: true };
  if (size > 0 && size <= 4) return { name, tier, batch: 2, actions: 24, descriptionChars: 360 };
  if (size >= 27) return { name, tier, batch: 6, actions: 72, descriptionChars: 900 };
  if (size >= 14) return { name, tier, batch: 4, actions: 56, descriptionChars: 680 };
  return { name, tier, batch: 4, actions: 40, descriptionChars: 520 };
}
// Image operations reuse modelBillions/profile metadata, but 4B is explicitly inclusive.
export function toolProfile(profile:string):ModelToolProfile {return {...baseToolProfile(profile),imageCompact:modelBillions(profile)<=4};}
export function imageMaterialInstruction(profile:ModelToolProfile):string {
 return profile.imageCompact?"\nSaved images: use real imageId and targetId from list_image_materials. For multiple requested images make one call per image, carrying forward each returned artifact ID. No project folder is needed. Insert appends; replace needs the exact existing index. Do not invent IDs or claim success before the result.":"\nSaved images: list_image_materials supplies real version and target IDs. place_saved_image inserts or replaces one selected object; optional width is pixels with preserved aspect ratio, caption keeps the user's language. Generated documents create a new version; notes update one file block. DOCX image index differs from PPTX slide index. Unsupported layouts and missing images are blockers, not permission to rebuild unrelated content. Verify the returned artifact before claiming success.";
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
  if(/image|photo|picture|illustrat|картин|фото|изображ|иллюстра/iu.test(_query)){core.add("list_image_materials");core.add("place_saved_image");}
  if(/test environment|sandbox|temporary (?:workspace|folder)|тестов[а-я]* сред|песочниц|временн[а-я]* папк|мини[ -]?пк/iu.test(_query)||(!available.some(t=>t.function.name==="write_file")&&/code|script|program|test file|код|скрипт|программ|тестов[а-я]* файл/iu.test(_query))){core.add("test_env_create");core.add("test_env_list");core.add("test_env_write");}
  if (core.has("test_env_create") && /(?:run|execute|launch|test_env_run_program|запуст|выполн|протест|проверь)/iu.test(_query)) core.add("test_env_run_program");
  if(/agent browser|browser|open (?:a |the )?(?:website|page)|браузер|откро[йи]\s+(?:сайт|страниц)|логи сайта/iu.test(_query)){core.add("agent_browser_open");}
  if (core.has("agent_browser_open") && /(?:read|inspect|link|title|url|current|agent_browser_current|прочит|ссылк|названи|адрес|текущ)/iu.test(_query)) core.add("agent_browser_current");
  // With attached source material keep the initial catalog focused on answering
  // from it. Saving a note remains discoverable and directly callable either way.
  if (!hasSources) {
    core.add("list_note_folders");
    core.add("create_personal_note");
  }
  return available.filter(tool => core.has(tool.function.name));
}

/** Load only relevant document schemas initially; every other tool stays discoverable. */
export function initialTaskTools(catalog: ToolCatalog, query: string, hasSources=false, tier: ModelCapabilityTier="compact", documentRequested=false) {
  const selected = new Set(selectTaskTools(catalog, query, hasSources, tier).map(tool=>tool.function.name));
  if (documentRequested) {
    selected.add("create_document");
    if (/edit|change|replace|correct|update|редакт|исправ|замен|измени/iu.test(query)) {
      selected.add("edit_document"); selected.add("read_word_document");
    }
    if (/xlsx|excel|spreadsheet|csv|tsv|таблиц/iu.test(query)) {
      for (const name of ["create_spreadsheet","read_spreadsheet","edit_spreadsheet"]) selected.add(name);
    }
    if (/convert|конверт|преобраз/iu.test(query)) selected.add("convert_document");
  }
  return definitions(catalog).filter(tool=>selected.has(tool.function.name));
}

const capabilityGroups: Record<string, readonly string[]> = {
  project_files: ["read_text_file", "read_multiple_files", "list_directory", "get_file_info", "search_files", "code_search", "write_file", "edit_file", "create_directory", "delete_path"],
  development: ["run_command", "process_session", "apply_patch", "code_intelligence"],
  test_environment:["test_env_create","test_env_list","test_env_read","test_env_write","test_env_copy","test_env_delete_file","test_env_run","test_env_fetch","test_env_run_program","test_env_programs"],
  browser:["agent_browser_open","agent_browser_current","agent_browser_logs","agent_browser_reset"],
  documents: ["list_image_materials", "place_saved_image", "create_document", "edit_document", "read_document", "read_word_document", "create_spreadsheet", "convert_document", "edit_spreadsheet", "read_spreadsheet"],
  web: ["web_search", "news_search", "image_search", "read_web_page"],
  personal_notes: ["list_image_materials", "place_saved_image", "list_note_folders", "create_personal_note"],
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
        'Enable additional tools when needed via groups (capability sets) or names (exact tool names). documents covers PDF/DOCX/PPTX/XLSX reading, creation, editing and conversion; visuals renders inline charts/tables; project_files and development add extra file/patch/LSP/process tools; test_environment creates disposable workspaces with approved isolated programs and HTTPS text fetch, no shell or raw network; browser reads approved public page snapshots; personal_notes and obsidian are separate stores. This only loads schemas; no action or extra permission.',
      parameters: {
        type: "object",
        properties: {
          groups: {
            type: "array",
            description: "Choose the needed capability. documents=read and create PDF/DOCX/PPTX, visuals=inline charts/tables, personal_notes=built-in notes, obsidian=separate vault, test_environment=disposable files.",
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
export function compactDefinitions(tools: ToolDefinition[], profile: ModelToolProfile, query = "", existingPlan = true, repairDocument = false) {
  const pptxRequested = /pptx|powerpoint|презентаци|слайд|presentation|slides/iu.test(query);
  const pptxOnly = pptxRequested &&
    !/docx|\bpdf\b|\bword\b/iu.test(query);
  const concise = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(concise);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
      [key, key === "description" && typeof entry === "string" ? entry.slice(0, 120) : concise(entry)]));
  };
  return tools.map((tool) => ({
    ...tool,
    function: {
      ...tool.function,
      description: tool.function.description?.slice(0, profile.descriptionChars),

      ...(profile.imageCompact&&!existingPlan&&tool.function.name==="update_plan"?(()=>{const schema=structuredClone(tool.function.parameters) as {properties:Record<string,unknown>&{steps:{items:{properties:Record<string,unknown>;required:string[]}}};required:string[]};delete schema.properties.planId;delete schema.properties.replaceSteps;schema.properties.operation={type:"string",enum:["create"]};delete schema.properties.steps.items.properties.id;schema.properties.steps.items.required=["text","status"];schema.required=["operation","title","steps"];return {parameters:schema,description:'Create a new saved plan. Use operation:"create", title and steps:[{text:"Observable action",status:"pending"}]. Omit planId and step IDs; the app assigns them. Do not invent IDs.'};})():{}),
      ...(profile.imageCompact&&tool.function.name==="place_saved_image"?(()=>{const schema=structuredClone(tool.function.parameters) as {properties:Record<string,unknown>};delete schema.properties.caption;delete schema.properties.width;return {parameters:schema,description:"Use an existing imageId and targetId. Insert appends one image. Replace needs the exact index. Source files stay unchanged. Never invent IDs."};})():{}),
      ...(profile.tier === "compact" && tool.function.name === "edit_spreadsheet" ? (() => {
        const schema=structuredClone(tool.function.parameters) as {properties:Record<string,unknown>;required:string[];allOf?:unknown;oneOf?:unknown};
        const undo=/\bundo\b|\brestore\b|отмен.{0,30}(?:правк|измен)|восстанов.{0,20}верси|откат/iu.test(query);
        delete schema.allOf;
        if(undo){delete schema.properties.edits;delete schema.properties.path;schema.required=["documentId","expectedSha256","undo"];schema.properties.undo={type:"boolean",const:true};}
        else {delete schema.properties.undo;schema.required=["expectedSha256","edits"];schema.oneOf=[{required:["documentId"]},{required:["path"]}];}
        return {parameters:schema,description:undo?"Restore the saved source snapshot of an edited generated documentId into a NEW XLSX artifact. Read its sha256 first. Use undo:true without cell edits.":"Change exact XLSX cells in a NEW artifact. Read sha256 first, then expectedSha256 and edits:[{sheet:\"Data\",cell:\"B2\",value:7,expected:5}]. Formula edits use formula instead of value. Source unchanged."};
      })() : {}),
      ...(profile.tier === "compact" && tool.function.name === "create_spreadsheet" ? (() => {
        const schema = structuredClone(tool.function.parameters) as {properties:{sheets:{items:{properties:Record<string, unknown>}}}};
        schema.properties.sheets.items.properties.rows = {type:"array",description:'Real JSON array of row arrays including headers, e.g. [["Region","Profit"],["North",{"formula":"B2-C2"}]]. NEVER write "=..." formula strings or quoted JSON. Cells: string, number, boolean, null, {"value":...,"numFmt"?,"hyperlink"?}, {"date":"YYYY-MM-DD"}, or {"formula":"SUM(B2:B4)","numFmt"?}.',items:{type:"array",items:{}}};
        return {parameters:schema};
      })() : {}),
      ...((profile.imageCompact || repairDocument && profile.tier !== "api") && !pptxRequested && tool.function.name === "create_document" ? (() => {
        const full = structuredClone(tool.function.parameters) as { properties:Record<string,unknown> };
        const properties = Object.fromEntries(["format","title","name","content",...(/style|design|оформ|дизайн|облож/iu.test(query)?["design"]:[]),...(/header|footer|колонтит|нумерац|table of contents|оглавлен/iu.test(query)?["word"]:[])].filter(k=>full.properties[k]).map(k=>[k,full.properties[k]]));
        return {parameters:{type:"object",properties,required:["format","content"],additionalProperties:false},description:'Create a complete downloadable file. Required format and content:the full Markdown text. No project folder is required. For saved PNG/JPEG, copy the supplied reference exactly inside Markdown image syntax on its own line; do not encode it again. Optional title/name. To produce DOCX AND PDF, call once per format with the full content each time. Use supplied facts only. No file exists until a successful result.'};
      })():{}),
      ...(profile.tier === "compact" && pptxOnly && tool.function.name === "create_document" &&
        (tool.function.parameters as { properties?: { format?: { enum?: string[] } } })?.properties?.format?.enum?.includes("pptx") ? (() => {
        const schema = structuredClone(tool.function.parameters) as {
          properties: Record<string, { properties?: Record<string, unknown>; items?: { properties?: Record<string, unknown> }; type?: string; enum?: string[] }>;
          required?: string[];
          anyOf?: unknown;
        };
        delete schema.properties.word;
        schema.properties.format = { type: "string", enum: ["pptx"] };
        if (schema.properties.design?.properties) {
          delete schema.properties.design.properties.cover;
          delete schema.properties.design.properties.orientation;
        }
        if (schema.properties.slides?.items?.properties) {
          for (const alias of ["type", "labels", "values", "name"])
            delete schema.properties.slides.items.properties[alias];
        }
        return { parameters: concise(schema), description:
          "Create one complete PPTX. Use Markdown content (one # heading per slide, no nested headings) OR slides as a real JSON array, never a quoted JSON string. Slides need title/layout; tables use rows, charts use chart, cards/comparison use columns. Use supplied facts only. Optional design, image/process and notes follow the schema. Claim success only after this tool succeeds." };
      })() : {}),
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
