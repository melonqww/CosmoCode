import { t } from "../i18n";
import { skillCatalog as catalog } from "./skills";
import { readPreference, writePreference } from "./workspaceStorage";

const key = "cosmocode.skill-commands.v1";
const format = /^[a-z][a-z0-9-]{0,47}$/;
export function commandValidation(
  id: string,
  command: string,
  commands: Record<string, string> = {},
): string | null {
  if (!format.test(command))
    return "Используйте 1–48 символов: английские строчные буквы, цифры и дефис. Начните с буквы; слэш уже добавлен.";
  if (catalog.some((skill) => skill.id !== id && (skill.id === command || commands[skill.id] === command)))
    return "Эта команда уже занята другим скиллом.";
  return null;
}
export function skillCommandOverrides(): Record<string, string> {
  try {
    const stored = readPreference<Record<string, string>>(key, {});
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    const result: Record<string, string> = {};
    for (const skill of catalog) {
      const value = stored[skill.id];
      if (typeof value === "string" && !commandValidation(skill.id, value, { ...stored, ...result }))
        result[skill.id] = value;
    }
    return result;
  } catch {
    return {};
  }
}
export function skillCommand(skill: { id: string }, commands = skillCommandOverrides()) {
  return commands[skill.id] ?? skill.id;
}
export function saveSkillCommand(id: string, command: string) {
  if (!catalog.some((skill) => skill.id === id)) throw new Error(t("Скилл отсутствует в каталоге"));
  const commands = skillCommandOverrides();
  const error = commandValidation(id, command, commands);
  if (error) throw new Error(error);
  if (command === id) delete commands[id];
  else commands[id] = command;
  return writePreference(key, commands);
}
export function resetSkillCommand(id: string) {
  const commands = skillCommandOverrides();
  delete commands[id];
  return writePreference(key, commands);
}
