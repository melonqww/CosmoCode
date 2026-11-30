import { useTranslation } from "react-i18next";
import type { Skill } from "../lib/skills";
import { skillCommand } from "../lib/skillPreferences";
import "./SkillCommandMenu.css";

export function SkillCommandMenu({
  listId,
  skills,
  active,
  usedIds = [],
  warning = "",
  onChoose,
}: {
  listId: string;
  skills: Skill[];
  active: number;
  usedIds?: string[];
  warning?: string;
  onChoose: (skill: Skill) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="skill-command-menu" id={listId} role="listbox" aria-label={t("Выбрать скилл")}>
      <div className="skill-command-heading" role="presentation">
        {t("Скиллы")}
      </div>
      {skills.map((skill, index) => (
        <button
          type="button"
          role="option"
          aria-selected={index === active}
          aria-disabled={usedIds.includes(skill.id)}
          tabIndex={-1}
          id={listId + "-" + index}
          key={skill.id}
          className={"skill-command-option" + (index === active ? " active" : "")}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onChoose(skill)}
        >
          <strong>
            /{skillCommand(skill)}
            {usedIds.includes(skill.id) && <small> · {t("Уже добавлен")}</small>}
          </strong>
          <span>{skill.origin === "user" ? skill.description : t(skill.description)}</span>
        </button>
      ))}
      {warning && (
        <p className="skill-command-empty" role="alert">
          {warning}
        </p>
      )}
      {!skills.length && (
        <p className="skill-command-empty" role="status">
          {t("Подходящих установленных скиллов нет. Установите скилл из каталога.")}
        </p>
      )}
      <div className="skill-command-hint" role="presentation">
        {t("↑↓ — выбор · Enter или Tab — вставить · Esc — закрыть")}
      </div>
    </div>
  );
}
