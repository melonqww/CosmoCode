import { localSkills, skillCatalog, type Skill, type SkillInstruction } from "./skills";
import { skillCommand, skillCommandOverrides } from "./skillPreferences";
import { t } from "../i18n";
/** Exclude fenced/inline code (including an unfinished fragment while typing). */
function codeRanges(text: string) {
  const ranges: { start: number; end: number }[] = [];
  for (let index = 0; index < text.length;) {
    if (index === 0 || text[index - 1] === "\n") {
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(text.slice(index));
      if (marker) {
        const start = index,
          opening = marker[1];
        index += marker[0].length;
        const closing = new RegExp(
          "^[ \\t]{0,3}" + opening[0] + "{" + opening.length + ",}[ \\t]*(?:\\n|$)",
          "gm",
        );
        closing.lastIndex = index;
        const end = closing.exec(text);
        index = end ? closing.lastIndex : text.length;
        ranges.push({ start, end: index });
        continue;
      }
      const indented = /^(?: {4}|\t)[^\n]*(?:\n|$)/.exec(text.slice(index));
      if (indented) {
        ranges.push({ start: index, end: index + indented[0].length });
        index += indented[0].length;
        continue;
      }
    }
    if (text[index] === "`" && (index === 0 || text[index - 1] !== "\\")) {
      const start = index;
      while (text[index] === "`") index++;
      const ticks = text.slice(start, index);
      let end = text.indexOf(ticks, index);
      while (end >= 0 && (text[end - 1] === "`" || text[end + ticks.length] === "`"))
        end = text.indexOf(ticks, end + 1);
      index =
        end < 0
          ? text.indexOf("\n", index) < 0
            ? text.length
            : text.indexOf("\n", index)
          : end + ticks.length;
      ranges.push({ start, end: index });
      continue;
    }
    index++;
  }
  return ranges;
}
/** English slash commands may appear anywhere outside paths and code. */
export function skillCommandQuery(
  text: string,
  cursor: number,
): { start: number; end: number; query: string } | null {
  const prefix = text.slice(0, cursor);
  const match = /(?:^|\s)\/([a-z0-9-]*)$/i.exec(prefix);
  if (!match) return null;
  const start = cursor - match[1].length - 1;
  if (codeRanges(text).some((range) => start >= range.start && start < range.end)) return null;
  // Do not replace a partial selection inside an existing path or token.
  if (
    text[cursor] &&
    !/[\s,;!?)]/.test(text[cursor]) &&
    !(text[cursor] === "." && (!text[cursor + 1] || /\s/.test(text[cursor + 1])))
  )
    return null;
  return { start, end: cursor, query: match[1].toLowerCase() };
}
export function matchingSkillCommands(skills: Skill[], query: string) {
  const normalized = query.toLowerCase();
  const commands = skillCommandOverrides();
  return skills
    .filter((skill) => skillCommand(skill, commands).includes(normalized))
    .sort(
      (a, b) =>
        Number(skillCommand(b, commands).startsWith(normalized)) -
          Number(skillCommand(a, commands).startsWith(normalized)) ||
        skillCommand(a, commands).localeCompare(skillCommand(b, commands)),
    );
}
export function insertSkillCommand(text: string, range: { start: number; end: number }, id: string) {
  const command = "/" + id;
  const tail = text.slice(range.end);
  const separator = tail.startsWith(" ") ? "" : " ";
  return {
    text: text.slice(0, range.start) + command + separator + tail,
    cursor: range.start + command.length + 1,
  };
}
const BUILTIN_SLASH_COMMANDS = new Set(["goal", "automation"]);

export function skillInvocations(text: string) {
  const commands = skillCommandOverrides();
  const result: { id: string; command: string; start: number; end: number }[] = [];
  if (/^create skill(?:\s|$)/i.test(text))
    result.push({ id: "create-skill", command: "create-skill", start: 0, end: 12 });
  const excluded = codeRanges(text);
  const pattern = /(?:^|\s)\/([a-z][a-z0-9-]*)(?=$|[\s,;!?)]|\.(?=\s|$))/gi;
  for (const match of text.matchAll(pattern)) {
    const start = match.index + match[0].length - match[1].length - 1;
    if (excluded.some((range) => start >= range.start && start < range.end)) continue;
    const command = match[1].toLowerCase();
    if (BUILTIN_SLASH_COMMANDS.has(command)) {
      result.push({ id: command, command, start, end: start + match[1].length + 1 });
      continue;
    }
    const skill = skillCatalog.find((item) => skillCommand(item, commands) === command);
    if (!skill) continue;
    result.push({ id: skill.id, command, start, end: start + match[1].length + 1 });
  }
  return result;
}
export function duplicateSkillCommand(text: string) {
  const seen = new Set<string>();
  for (const skill of skillInvocations(text)) {
    if (seen.has(skill.id)) return skill.command;
    seen.add(skill.id);
  }
  return null;
}
export function requestedSkillIds(text: string) {
  return [
    ...new Set(
      skillInvocations(text)
        .filter((skill) => !BUILTIN_SLASH_COMMANDS.has(skill.id))
        .map((skill) => skill.id),
    ),
  ];
}
export async function loadRequestedSkillInstructions(text: string): Promise<SkillInstruction[]> {
  // Ordinary messages do not need the skill catalogue. Refresh first only when
  // an invocation could require discovery of a personal command/alias.
  if (!/(?:^|\s)\/[a-z]/i.test(text) && !/^create skill(?:\s|$)/i.test(text)) return [];
  await localSkills.list();
  const duplicate = duplicateSkillCommand(text);
  if (duplicate)
    throw new Error(
      t("Скилл /{{command}} уже есть в поле ввода. Его нельзя добавить дважды.", { command: duplicate }),
    );
  const ids = requestedSkillIds(text);
  if (!ids.length) return [];
  // Every read revalidates installation and hashes in Rust. Failure blocks sending:
  // a slash invocation must never silently become a request without its instructions.
  return Promise.all(
    ids.map(async (id) => {
      const skill = skillCatalog.find((skill) => skill.id === id)!;
      // Preparing prompt context is not an action performed by the model.
      const resource = await localSkills.read(id, "SKILL.md");
      return {
        id,
        revision: skill.revision,
        source: resource.source,
        content: resource.content,
        resources: resource.resources,
      };
    }),
  );
}
