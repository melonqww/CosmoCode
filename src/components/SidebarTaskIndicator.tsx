import { t } from "../i18n";
import type { SidebarActivity } from "../lib/sidebarChatActivity";
import "./SidebarTaskIndicator.css";
export function SidebarTaskIndicator({ state }: { state: SidebarActivity }) {
  if (!state) return null;
  return (
    <span
      className={"sidebar-task-status " + state}
      role="img"
      aria-label={t(
        state === "waiting" ? "Ждёт ответа" : state === "running" ? "Задача выполняется" : "Ответ готов.",
      )}
    >
      <span
        className={
          state === "waiting"
            ? "sidebar-task-waiting"
            : state === "running"
              ? "sidebar-task-spinner"
              : "sidebar-task-complete"
        }
      >
        {state === "waiting" ? "?" : null}
      </span>
    </span>
  );
}
