---
name: create-skill
description: Create a reusable personal skill from the user's workflow, examples and desired result, then save it to CosmoCode My skills.
---

# Create a personal skill

Use this workflow when the user asks to create a reusable skill. Respond in the user's language.

Understand what the skill should do, when it should be used, and what a successful result looks like. Use the current request and examples already given. If essential information is missing, ask a short question about the task, expected result or constraints. Do not ask for facts already provided. For a bare `create skill` request, explain that you need the task and desired result, and invite an example.

Choose a short English lowercase command using letters, digits and hyphens, starting with a letter (maximum 48 characters). Show the chosen command in the completion message. The name and short description may use the user's language.

Write self-contained Markdown instructions for another assistant. Include the purpose, when to use it, the useful workflow, inputs and output expectations, and concrete constraints from the user. Avoid generic advice and invented requirements. Optional reference files should contain only substantial supporting information that is genuinely needed. Never put API keys, passwords or personal secrets into a skill.

Use the `create_skill` tool with id, name, description, instructions (the Markdown body, without YAML frontmatter), and optional resources (relative .md/.txt/.json files). CosmoCode generates valid name/description frontmatter, validates paths and command collisions, and saves the package atomically under its managed skills directory. Never write directly into the application directory or guess profile paths. Do not overwrite another skill. If a name is occupied, choose another command.

This tool is unavailable in planning mode. Prepare instructions and explain that saving needs execution mode. Existing action permissions still apply. Skills are instructions: creating one does not install runtimes, connect MCP servers, execute scripts, or grant access. Use only tools actually available in CosmoCode; describe external prerequisites accurately.

In the generated instructions, name a tool only if it appears in the available tool definitions. Otherwise describe the operation in ordinary language. Do not invent tool names, note IDs, file paths or extra inputs; use text already supplied by the user when it is sufficient.

After a successful create_skill result, call read_skill with the returned id to check the saved instructions before answering. Do not create the skill a second time. Then tell the user the skill is in My skills and can be invoked with its /command. If saving failed or was declined, explain that it was not created. Do not claim success from merely drafting instructions. Suggest one realistic first request for the new skill.
