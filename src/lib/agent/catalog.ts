export const MAX_PARALLEL_READS = 4;
export const PARALLEL_READ_ONLY_TOOLS = new Set([
  "read_text_file",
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
  "read_skill",
  "find_skills",
  "read_web_page",
  "web_search",
  "news_search",
  "image_search",
]);
export const toolLabels: Record<string, string> = {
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
        'Search Markdown notes in the user\'s connected Obsidian Vault by a specific topic or keyword (do not search for the word "Obsidian" itself — use obsidian_list_notes to list the vault).',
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
        "Read the full Markdown content of a specific note in the user's connected Obsidian Vault by its relativePath.",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative path to the .md note inside the Obsidian Vault",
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
            description: "Optional name of the attached image from the user's message (defaults to the first attached image).",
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
export const obsidianToolNames = new Set(obsidianTools.map((tool) => tool.function.name));
export const obsidianWrites = new Set(["obsidian_write_note", "obsidian_append_note", "obsidian_create_folder", "obsidian_attach_image"]);
