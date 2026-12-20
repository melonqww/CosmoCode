const ALLOWED_SUBAGENT_CONTEXTS = [16000, 32000, 64000, 96000, 128000, 192000, 256000] as const;

export const spawnSubagentTool = {
  type: "function" as const,
  function: {
    name: "spawn_subagent",
    description:
      "Spawn an isolated project subagent (or continue an existing one via subagentId) to perform a self-contained coding, research, or document creation task in the current project. Subagents have full project tools (read/edit code, commands, DOCX/PPTX/XLSX/PDF documents, web search, skills, MCP) but cannot spawn nested subagents. Only available in project chats.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short descriptive name for this subagent (e.g. 'Backend API Worker', 'Deck Builder').",
        },
        task: {
          type: "string",
          description: "Clear, self-contained instructions describing what the subagent must do and return.",
        },
        model: {
          type: "string",
          description:
            "Optional exact model ID from available local or API models (defaults to the current chat model).",
        },
        effort: {
          type: "string",
          enum: ["minimal", "low", "medium", "high", "xhigh"],
          description:
            "Optional reasoning effort level ONLY for models that support discrete effort levels (e.g. Qwen 4 35B or level-capable API models). Omit for toggle-only thinking models.",
        },
        thinking: {
          type: "boolean",
          description:
            "Optional boolean to enable or disable thinking for toggle-only thinking models (e.g. Qwen3.5 4B/9B).",
        },
        contextLimit: {
          type: "integer",
          enum: [...ALLOWED_SUBAGENT_CONTEXTS],
          description:
            "Optional context window size in tokens for the subagent's own isolated context. Must be one of the supported discrete choices (16000, 32000, 64000, 96000, 128000, 192000, 256000).",
        },
        subagentId: {
          type: "string",
          description: "Optional existing subagent ID from this chat to continue its conversation with a follow-up task.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of project file paths or filenames of documents/images attached earlier in the parent chat to attach to this subagent.",
        },
      },
      required: ["name", "task"],
      additionalProperties: false,
    },
  },
};

export const messageParentTool = {
  type: "function" as const,
  function: {
    name: "message_parent",
    description:
      "Send a concise status update, key finding, blocker, or created-artifact report to the parent coordinator chat.",
    parameters: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Message content to deliver to the parent chat.",
        },
        status: {
          type: "string",
          enum: ["progress", "info", "blocked", "done"],
          description: "Optional message category.",
        },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
};

