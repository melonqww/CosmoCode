import { CloseIcon } from "../ui/CloseIcon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { DisclosureIcon, TerminalIcon } from "../ui/Icons";
import { FolderIcon, SearchIcon } from "./AppIcons";
import { projectFolders, treeFileLabel } from "../../lib/workspaceHelpers";
import type { Project, ProjectEntry } from "../../types/workspace";

export function ProjectFilesPanel({
  project,
  onClose,
  onChooseFolder,
  onOpenFile,
  onOpenFolder,
  onOpenTerminal,
}: {
  project: Project;
  onClose: () => void;
  onChooseFolder: () => void;
  onOpenFile: (root: string, relativePath: string) => void;
  onOpenFolder: (root: string, relativePath?: string) => void;
  onOpenTerminal: (root: string) => void;
}) {
  const roots = projectFolders(project);
  const [rootIndex, setRootIndex] = useState(0);
  const activeRoot = roots[Math.min(rootIndex, roots.length - 1)];
  const currentRoot = useRef(activeRoot);
  currentRoot.current = activeRoot;
  const [filter, setFilter] = useState("");
  const [entriesByFolder, setEntriesByFolder] = useState<Record<string, ProjectEntry[]>>({});
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  useEffect(() => {
    setFilter("");
    setEntriesByFolder({});
    setExpandedFolders(new Set());
    setError("");
    if (!activeRoot) return;
    let current = true;
    void invoke<ProjectEntry[]>("read_project_directory", { root: activeRoot, relativePath: null })
      .then((entries) => {
        if (current) setEntriesByFolder({ "": entries });
      })
      .catch((reason) => {
        if (current) setError(String(reason));
      });
    return () => {
      current = false;
    };
  }, [project.id, activeRoot]);

  async function toggleFolder(entry: ProjectEntry) {
    const isOpen = expandedFolders.has(entry.relativePath);
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (isOpen) next.delete(entry.relativePath);
      else next.add(entry.relativePath);
      return next;
    });
    if (!isOpen && activeRoot && !Object.prototype.hasOwnProperty.call(entriesByFolder, entry.relativePath)) {
      try {
        const requestRoot = activeRoot;
        const children = await invoke<ProjectEntry[]>("read_project_directory", {
          root: activeRoot,
          relativePath: entry.relativePath,
        });
        if (currentRoot.current !== requestRoot) return;
        setEntriesByFolder((current) => ({ ...current, [entry.relativePath]: children }));
      } catch (reason) {
        setError(String(reason));
      }
    }
  }

  const renderEntries = (parent = "", depth = 0): ReactNode =>
    (entriesByFolder[parent] ?? [])
      .filter(
        (entry) =>
          !filter.trim() || entry.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
      )
      .map((entry) => (
        <div key={entry.relativePath}>
          <div className="file-tree-entry" style={{ paddingLeft: 4 + depth * 14 }}>
            {entry.isDirectory ? (
              <button
                type="button"
                className="tree-expand"
                aria-label={
                  (expandedFolders.has(entry.relativePath) ? t("Свернуть") : t("Раскрыть")) +
                  t(" папку ") +
                  entry.name
                }
                aria-expanded={expandedFolders.has(entry.relativePath)}
                onClick={() => void toggleFolder(entry)}
              >
                <DisclosureIcon
                  className={"tree-chevron " + (expandedFolders.has(entry.relativePath) ? "expanded" : "")}
                  direction="right"
                />
              </button>
            ) : (
              <span className="tree-expand-spacer" />
            )}
            <button
              type="button"
              className={"file-tree-row " + (entry.isDirectory ? "directory" : "file")}
              data-tooltip={entry.isDirectory ? t("Открыть папку в Проводнике") : undefined}
              onClick={() => {
                if (activeRoot) {
                  if (entry.isDirectory) onOpenFolder(activeRoot, entry.relativePath);
                  else onOpenFile(activeRoot, entry.relativePath);
                }
              }}
            >
              {entry.isDirectory ? (
                <FolderIcon />
              ) : (
                <span className="tree-file-type">{treeFileLabel(entry.name)}</span>
              )}
              <span className="truncate">{entry.name}</span>
            </button>
          </div>
          {entry.isDirectory &&
            expandedFolders.has(entry.relativePath) &&
            renderEntries(entry.relativePath, depth + 1)}
        </div>
      ));

  const folderName = activeRoot?.split(/[\\/]/).filter(Boolean).pop() ?? project.name;
  return (
    <aside className="project-files-panel">
      <header className="project-files-header">
        <button
          type="button"
          className="project-folder-title"
          disabled={!activeRoot}
          data-tooltip={activeRoot ? t("Открыть папку проекта в Проводнике") : undefined}
          onClick={() => activeRoot && onOpenFolder(activeRoot)}
        >
          <span>
            <FolderIcon />
          </span>
          <div>
            <strong>{folderName}</strong>
            <small>{activeRoot ?? t("Папка не выбрана")}</small>
          </div>
        </button>
        <div className="project-files-actions">
          <button
            type="button"
            className="project-terminal"
            disabled={!activeRoot}
            data-tooltip={t("Открыть командную строку")}
            aria-label={t("Открыть командную строку в папке проекта")}
            onClick={() => activeRoot && onOpenTerminal(activeRoot)}
          >
            <TerminalIcon />
          </button>
          <button
            type="button"
            className="panel-close"
            onClick={onClose}
            data-tooltip={t("Скрыть файлы проекта")}
            aria-label={t("Скрыть файлы проекта")}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </header>
      {roots.length > 1 && (
        <div className="project-root-switcher" role="group" aria-label={t("Папки проекта")}>
          {roots.map((root, index) => (
            <button
              type="button"
              key={root}
              aria-pressed={activeRoot === root}
              className={activeRoot === root ? "active" : ""}
              data-tooltip={root}
              onClick={() => setRootIndex(index)}
            >
              <FolderIcon />
              <span>{root.split(/[\\/]/).filter(Boolean).pop() ?? root}</span>
            </button>
          ))}
        </div>
      )}
      {!activeRoot ? (
        <div className="project-files-empty">
          <p>{t("Выберите папку, чтобы увидеть её файлы.")}</p>
          <button onClick={onChooseFolder}>{t("Выбрать папку проекта")}</button>
        </div>
      ) : (
        <>
          <label className="file-filter">
            <SearchIcon />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t("Найти файл…")}
              aria-label={t("Найти файл")}
            />
          </label>
          {error && <div className="file-tree-error">{error}</div>}
          <div className="file-tree">
            {renderEntries()}
            {!error && entriesByFolder[""]?.length === 0 && (
              <p className="file-tree-empty">{t("Папка пуста")}</p>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
