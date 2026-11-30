import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import "./ForkTabs.css";

export type ForkTabItem = {
  id: string;
  title: string;
  isRoot: boolean;
  parentTitle?: string;
};

type ForkTabsProps = {
  tabs: ForkTabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onRename: (id: string, nextTitle: string) => void;
  onDelete: (id: string) => void;
};

export function ForkTabs({ tabs, activeId, onSelect, onRename, onDelete }: ForkTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{ tab: ForkTabItem; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);

  if (tabs.length <= 1) return null;

  const commitRename = (id: string) => {
    const trimmed = draft.trim().slice(0, 48);
    if (trimmed) onRename(id, trimmed);
    setEditingId(null);
  };

  return (
    <>
      <div className="fork-tabs" role="tablist" aria-label={t("Ветки чата")}>
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const editing = editingId === tab.id;
          const tooltip = tab.isRoot
            ? t("Основной чат")
            : tab.parentTitle
              ? t("Форк от «{{parent}}» · ПКМ — меню", { parent: tab.parentTitle })
              : t("ПКМ — переименовать или удалить");
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              className={`fork-tab${active ? " active" : ""}`}
              data-tooltip={tooltip}
              onClick={() => {
                if (!editing) onSelect(tab.id);
              }}
              onDoubleClick={() => {
                if (tab.isRoot) return;
                setEditingId(tab.id);
                setDraft(tab.title);
              }}
              onContextMenu={(event) => {
                if (tab.isRoot) return;
                event.preventDefault();
                event.stopPropagation();
                setMenu({
                  tab,
                  x: Math.min(event.clientX, window.innerWidth - 220),
                  y: Math.min(event.clientY, window.innerHeight - 130),
                });
              }}
              onKeyDown={(event) => {
                if (!editing && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onSelect(tab.id);
                }
              }}
            >
              <span className="fork-tab-dot" aria-hidden="true" />
              {editing ? (
                <input
                  className="fork-tab-input"
                  autoFocus
                  maxLength={48}
                  value={draft}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => commitRename(tab.id)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") commitRename(tab.id);
                    if (event.key === "Escape") setEditingId(null);
                  }}
                />
              ) : (
                <span className="fork-tab-label">{tab.isRoot ? t("Основной") : tab.title}</span>
              )}
            </div>
          );
        })}
      </div>
      {menu &&
        createPortal(
          <div className="context-menu-backdrop" onMouseDown={() => setMenu(null)}>
            <div
              className="context-menu fork-tab-menu"
              role="menu"
              style={{ left: menu.x, top: menu.y }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {menu.tab.parentTitle && (
                <div className="fork-tab-menu-origin">
                  {t("Форк от: {{parent}}", { parent: menu.tab.parentTitle })}
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setEditingId(menu.tab.id);
                  setDraft(menu.tab.title);
                  setMenu(null);
                }}
              >
                {t("Переименовать")}
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  const id = menu.tab.id;
                  setMenu(null);
                  onDelete(id);
                }}
              >
                {t("Удалить ветку")}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
