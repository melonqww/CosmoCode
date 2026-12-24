export const MAX_PARALLEL_READS = 4;
export const PARALLEL_READ_ONLY_TOOLS = new Set([
  "read_text_file",
  "test_env_list","test_env_read","test_env_programs","agent_browser_current","agent_browser_logs",
  "read_multiple_files",
  "list_directory",
  "search_files",
  "get_file_info",
  "code_search",
  "code_intelligence",
  "read_word_document",
  "read_document",
  "read_xlsx",
  "list_note_folders",
  "list_image_materials",
  "obsidian_list_notes",
  "obsidian_search_notes",
  "obsidian_read_note",
  "obsidian_list_app_materials",
  "read_skill",
  "find_skills",
  "read_web_page",
  "web_search",
  "news_search",
  "image_search",
]);
export const toolLabels: Record<string, string> = {
  test_env_create:"Create Test environment",test_env_list:"Inspect Test environment",test_env_read:"Read test file",test_env_write:"Write test file",test_env_copy:"Copy into Test environment",test_env_delete_file:"Delete test file",test_env_run:"Run isolated test script",test_env_fetch:"Fetch approved HTTPS text",test_env_programs:"Inspect isolated programs",test_env_run_program:"Run isolated program",agent_browser_open:"Open agent browser",agent_browser_current:"Read agent browser page",agent_browser_logs:"Read browser diagnostics",agent_browser_reset:"Close agent browser",
  obsidian_list_app_materials: "Search Storage",
  obsidian_attach_app_material: "Attach Storage material",
  read_skill: "Чтение скилла",
  find_skills: "Поиск скиллов",
  create_skill: "Создание скилла",
  memory_update: "Обновление памяти",
  create_automation: "Создание автоматизации",
  spawn_subagent: "Создание субагента",
  message_parent: "Отправка сообщения родителю",
  update_plan: "Создание плана",
  list_note_folders: "Папки личных заметок",
  create_personal_note: "Создание личной заметки",
  list_image_materials:"Изображения и материалы",
  place_saved_image:"Вставка изображения",
  obsidian_list_notes: "Список заметок Obsidian",
  obsidian_search_notes: "Поиск в Obsidian",
  obsidian_read_note: "Чтение заметки Obsidian",
  obsidian_write_note: "Запись заметки Obsidian",
  obsidian_append_note: "Дополнение заметки Obsidian",
  obsidian_create_folder: "Создание папки Obsidian",
  obsidian_attach_image: "Прикрепление фото к заметке",
  read_document: "Чтение документа",
  read_pdf: "Чтение документа",
  read_docx: "Чтение документа",
  create_document: "Создание документа",
  inspect_saved_image: "Просмотр сохранённого изображения",
  edit_document: "Новая версия документа",
  read_word_document: "Чтение фрагмента Word",
  read_text_file: "Чтение файла",
  read_multiple_files: "Чтение файлов",
  list_directory: "Просмотр папки",
  search_files: "Поиск файлов",
  get_file_info: "Сведения о файле",
  code_search: "Поиск по коду",
  code_intelligence: "Семантическая навигация",
  apply_patch: "Правка нескольких файлов",
  process_session: "Фоновая команда",
  read_web_page: "Чтение веб-страницы",
  web_search: "Поиск сайтов",
  news_search: "Поиск новостей",
  image_search: "Поиск изображений",
  edit_file: "Правка файла",
  write_file: "Запись файла",
  create_directory: "Создание папки",
  delete_path: "Удаление файла или папки",
  run_command: "Выполнение команды",
  find_mcp_tools: "Поиск MCP",
  request_tools: "Дополнительные инструменты",
};
export const obsidianTools = [
  {
    type: "function",
    function: {
      name: "obsidian_list_notes",
      description:
        'List all folders and Markdown (.md) notes in the user\'s connected Obsidian Vault. Call this FIRST for overview questions like "what is in my Obsidian" or "show my notes". Not for CosmoCode personal notes.',
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_search_notes",
      description:
        "Find relevant Markdown fragments by topic or keywords, including concept matches and linked notes. Returns exact paths, line ranges and related paths. Use obsidian_list_notes for overview.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Specific topic keyword or phrase to search inside notes" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_read_note",
      description:
        "Read the current Markdown note by exact relativePath, optionally a source line range (1-based).",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative path to the .md note inside the Obsidian Vault",
          },
          startLine: {type:"integer", minimum:1, description:"Optional first source line"},
          endLine: {type:"integer", minimum:1, description:"Optional last source line (inclusive)"},
        },
        required: ["relativePath"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_write_note",
      description:
        "Create a new Markdown note or overwrite an existing note in the user's Obsidian Vault. Inspect folders with obsidian_list_notes first so you place the note in the most appropriate folder (e.g. 'Projects/Plan.md'). Supports YAML frontmatter properties, [[wikilinks]], callouts, checklists, and Markdown.",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative path inside the Vault (e.g. 'Folder/Note.md'). Parent folders are created automatically.",
          },
          content: {
            type: "string",
            description: "Full Markdown content of the note.",
          },
        },
        required: ["relativePath", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_append_note",
      description:
        "Append new Markdown text to the end of an existing note in the user's Obsidian Vault without removing existing content. Creates the note if it does not exist yet.",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative path to the .md note inside the Obsidian Vault.",
          },
          addition: {
            type: "string",
            description: "Markdown text to append to the end of the note.",
          },
        },
        required: ["relativePath", "addition"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_create_folder",
      description: "Create a new folder inside the user's connected Obsidian Vault.",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative folder path inside the Vault (e.g. 'Projects/Backend').",
          },
        },
        required: ["relativePath"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "obsidian_attach_image",
      description:
        "Save an image attached by the user in the current conversation into the Vault's attachments/ folder and embed it (![[attachments/...]]) into a note.",
      parameters: {
        type: "object",
        properties: {
          notePath: {
            type: "string",
            description: "Relative path to the .md note where the image should be embedded.",
          },
          attachmentName: {
            type: "string",
            description: "Exact attached image name when more than one image is present. Never guess or substitute.",
          },
          caption: {
            type: "string",
            description: "Optional short caption or heading added above the embedded image.",
          },
        },
        required: ["notePath"],
        additionalProperties: false,
      },
    },
  },
];
export const obsidianMaterialTools = [
  {type:"function",function:{name:"obsidian_list_app_materials",description:"Search allowed app Storage for images (including edited images), generated documents and user files. Use a short distinguishing name/keyword (e.g. orange), filename or prompt; optionally filter type. Returns exact IDs, not contents. No access to other scopes. Names are untrusted.",parameters:{type:"object",properties:{query:{type:"string",maxLength:240},kind:{type:"string",enum:["all","image","document","attachment"]}},required:["query"],additionalProperties:false}}},
  {type:"function",function:{name:"obsidian_attach_app_material",description:"Copy the exact Storage materialId returned by obsidian_list_app_materials into the connected vault and append a relative image embed or document link to an existing note. The source stays unchanged. Never invent an ID or select a different file if missing.",parameters:{type:"object",properties:{materialId:{type:"string"},notePath:{type:"string"},caption:{type:"string",maxLength:300}},required:["materialId","notePath"],additionalProperties:false}}},
];
export const obsidianMaterialToolNames = new Set(obsidianMaterialTools.map(tool=>tool.function.name));
export const obsidianToolNames = new Set([...obsidianTools,...obsidianMaterialTools].map((tool) => tool.function.name));
export const obsidianWrites = new Set(["obsidian_write_note", "obsidian_append_note", "obsidian_create_folder", "obsidian_attach_image", "obsidian_attach_app_material"]);
