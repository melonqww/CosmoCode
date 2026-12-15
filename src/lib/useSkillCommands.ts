import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { installedSkillIndex, type Skill } from "./skills";
import {
  duplicateSkillCommand,
  insertSkillCommand,
  matchingSkillCommands,
  skillCommandQuery,
  skillInvocations,
} from "./skillCommands";
import { skillCommand } from "./skillPreferences";
import { useTranslation } from "react-i18next";

export function useSkillCommands(
  text: string,
  setText: (value: string) => void,
  input: RefObject<HTMLTextAreaElement | null>,
  scope: string,
  disabled: boolean,
) {
  const { t } = useTranslation();
  const listId = useId();
  const [skills, setSkills] = useState<Skill[]>([]),
    [cursor, setCursor] = useState(0),
    [focused, setFocused] = useState(false),
    [dismissed, setDismissed] = useState(""),
    [selection, setSelection] = useState({ key: "", index: 0 });
  const alive = useRef(true),
    request = useRef(0);
  const range = focused && !disabled ? skillCommandQuery(text, cursor) : null;
  const key = scope + "|" + text + "|" + cursor;
  const open = !!range && dismissed !== key;
  const matches = range ? matchingSkillCommands(skills, range.query) : [];
  const active = selection.key === key ? Math.min(selection.index, Math.max(0, matches.length - 1)) : 0;
  const [attempt, setAttempt] = useState({ key: "", command: "" });
  const duplicate = duplicateSkillCommand(text);
  const warningCommand = duplicate ?? (attempt.key === key ? attempt.command : "");
  const warning = warningCommand
    ? t("Скилл /{{command}} уже есть в поле ввода. Его нельзя добавить дважды.", { command: warningCommand })
    : "";
  const usedIds = skillInvocations(text)
    .filter((item) => (!range || item.start !== range.start) && !item.section)
    .map((item) => item.id);
  async function refresh() {
    const sequence = ++request.current;
    const goalEntry: Skill = {
      id: "goal",
      name: "Режим марафона (/goal)",
      description: "Автономное выполнение задачи до полного результата без ограничений по шагам и времени.",
      details: "Запускает автономный режим /goal с защитой от сна и автовосстановлением.",
      capabilities: [],
      author: "CosmoCode",
      license: "MIT",
      repository: "",
      revision: "builtin",
      folder: "",
      licenseSource: "",
      keywords: "goal marathon autonomous марафон цель автономно",
      files: [],
      origin: "builtin",
    };
    const automationEntry: Skill = {
      id: "automation",
      name: "Создать автоматизацию (/automation)",
      description: "Настроить задачу по расписанию (ежедневно, по дням недели, по интервалу или одноразово) с помощью ИИ.",
      details: "Агент уточнит задачу и расписание и создаст готовую автоматизацию.",
      capabilities: [],
      author: "CosmoCode",
      license: "MIT",
      repository: "",
      revision: "builtin",
      folder: "",
      licenseSource: "",
      keywords: "automation schedule cron timer автоматизация расписание таймер",
      files: [],
      origin: "builtin",
    };
    try {
      const entries = await installedSkillIndex();
      if (alive.current && sequence === request.current) {
        setSkills([
          goalEntry,
          automationEntry,
          ...entries.filter((s) => s.id !== "goal" && s.id !== "automation"),
        ]);
      }
    } catch {
      if (alive.current && sequence === request.current) setSkills([goalEntry, automationEntry]);
    }
  }
  useEffect(() => {
    alive.current = true;
    void refresh();
    const changed = () => {
      void refresh();
    };
    window.addEventListener("cosmocode-skills-changed", changed);
    return () => {
      alive.current = false;
      request.current++;
      window.removeEventListener("cosmocode-skills-changed", changed);
    };
  }, []);
  useEffect(() => {
    setFocused(input.current === document.activeElement);
    setCursor(input.current?.selectionStart ?? 0);
    setDismissed("");
  }, [scope, input]);
  useEffect(() => {
    if (open) document.getElementById(listId + "-" + active)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);
  function updateCursor() {
    setCursor(input.current?.selectionStart ?? text.length);
  }
  function focus() {
    setFocused(true);
    setDismissed("");
    updateCursor();
    void refresh();
  }
  function choose(skill: Skill) {
    if (!range) return;
    if (usedIds.includes(skill.id)) {
      setAttempt({ key, command: skillCommand(skill) });
      return;
    }
    const next = insertSkillCommand(text, range, skillCommand(skill));
    setText(next.text);
    setCursor(next.cursor);
    setDismissed("");
    window.requestAnimationFrame(() => {
      if (input.current?.value === next.text) {
        input.current.focus();
        input.current.setSelectionRange(next.cursor, next.cursor);
      }
    });
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(key);
      return true;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const count = matches.length;
      setSelection({
        key,
        index: !count
          ? 0
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : (active + (event.key === "ArrowDown" ? 1 : -1) + count) % count,
      });
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      if (event.key === "Tab" && !matches.length) return false;
      event.preventDefault();
      if (matches[active]) choose(matches[active]);
      return true;
    }
    return false;
  }
  const invocations = skillInvocations(text).filter((item) => skills.some((skill) => skill.id === item.id));
  return {
    listId,
    open,
    matches,
    active,
    usedIds,
    warning,
    invocations,
    choose,
    onKeyDown,
    updateCursor,
    focus,
    blur: () => setFocused(false),
  };
}
