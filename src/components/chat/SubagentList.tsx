import { useState } from "react";
import { t } from "../../i18n";
import type { AgentEvent } from "../../lib/chatLifecycle";
import subagentBadgeIconUrl from "../../assets/subagent-icon.png";
import { HoverPopover, MenuPages } from "../ui/HoverPopover";

export type SubagentRef = NonNullable<AgentEvent["subagent"]>;

export function SubagentTriggerIcon() {
  return <img src={subagentBadgeIconUrl} alt="" className="subagent-trigger-badge" />;
}

export function subagentStatusLabel(status: SubagentRef["status"]): string {
  switch (status) {
    case "running":
      return t("Работает");
    case "queued":
      return t("В очереди");
    case "completed":
      return t("Готово");
    case "stopped":
      return t("Остановлен");
    case "failed":
      return t("Ошибка");
    default:
      return status;
  }
}

export function SubagentList({
  subagents,
  onOpenSubagent,
}: {
  subagents: SubagentRef[];
  onOpenSubagent?: (subagentId: string) => void;
}) {
  const [page, setPage] = useState(0);
  if (!subagents.length) return null;
  const current = Math.min(page, Math.max(0, Math.ceil(subagents.length / 4) - 1));
  return (
    <HoverPopover
      className="source-menu-anchor subagent-menu-anchor"
      label={t("Субагенты: {{count}}", { count: subagents.length })}
      icon={<SubagentTriggerIcon />}
    >
      <strong>
        {t("Субагенты")} · {subagents.length}
      </strong>
      <div className="message-links-list subagent-popover-list">
        {subagents.slice(current * 4, current * 4 + 4).map((sub) => (
          <button
            type="button"
            className="subagent-popover-item"
            key={sub.id}
            onClick={() => onOpenSubagent?.(sub.id)}
          >
            <span className="subagent-popover-meta">
              <span className="subagent-popover-name">{sub.name}</span>
              <small className="subagent-popover-sub">
                {sub.modelDisplayName} ·{" "}
                <span className={`subagent-status-text ${sub.status}`}>
                  {subagentStatusLabel(sub.status)}
                </span>
              </small>
            </span>
          </button>
        ))}
      </div>
      <MenuPages count={subagents.length} page={current} onChange={setPage} />
    </HoverPopover>
  );
}
