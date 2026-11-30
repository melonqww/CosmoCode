import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import "./FolderNavigation.css";
export type FolderCrumb = { id: string; name: string };
export function folderBreadcrumbs(
  folders: { id: string; name: string; parentId?: string | null }[],
  selected: string | null,
): FolderCrumb[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  const result: FolderCrumb[] = [];
  let id = selected;
  while (id && !seen.has(id)) {
    seen.add(id);
    const folder = byId.get(id);
    if (!folder) break;
    result.unshift({ id: folder.id, name: folder.name });
    id = folder.parentId ?? null;
  }
  return result;
}
export function FolderNavigation({
  allLabel,
  allActive,
  onAll,
  canBack,
  canForward,
  onBack,
  onForward,
  crumbs,
  onCrumb,
}: {
  allLabel: string;
  allActive: boolean;
  onAll: () => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  crumbs: FolderCrumb[];
  onCrumb: (id: string) => void;
}) {
  const { t } = useTranslation();
  const path = useRef<HTMLElement>(null);
  const fullPath = crumbs.map((crumb) => crumb.name).join(" / ");
  useEffect(() => {
    if (path.current) path.current.scrollLeft = path.current.scrollWidth;
  }, [fullPath]);
  return (
    <div className="notes-feed-navigation storage-folder-navigation">
      <button type="button" className="notes-all-button" aria-pressed={allActive} onClick={onAll}>
        {allLabel}
      </button>
      <div className="storage-navigation-arrows">
        <button
          type="button"
          disabled={!canBack}
          aria-label={t("Назад")}
          data-tooltip={t("Назад")}
          onClick={onBack}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m14 6-6 6 6 6" />
          </svg>
        </button>
        <button
          type="button"
          disabled={!canForward}
          aria-label={t("Вперёд")}
          data-tooltip={t("Вперёд")}
          onClick={onForward}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m10 6 6 6-6 6" />
          </svg>
        </button>
      </div>
      {crumbs.length > 0 && (
        <nav ref={path} className="storage-folder-path" aria-label={t("Путь к папке")}>
          {crumbs.map((crumb, index) => (
            <span key={crumb.id}>
              {index > 0 && (
                <span className="storage-path-slash" aria-hidden="true">
                  /
                </span>
              )}
              <button
                type="button"
                data-tooltip={crumb.name}
                aria-current={index === crumbs.length - 1 ? "location" : undefined}
                onClick={() => onCrumb(crumb.id)}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </nav>
      )}
    </div>
  );
}
