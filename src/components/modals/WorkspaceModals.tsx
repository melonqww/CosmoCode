import { AgentAccessSettings } from "./AgentAccessSettings";
import { EmojiPicker } from "../EmojiPicker";
import { CloseIcon } from "../ui/CloseIcon";
import type { FormEvent } from "react";
import { t } from "../../i18n";
import { type Chat, type Project, type ProjectEditorDraft } from "../../types/workspace";
import { FolderIcon } from "../app/AppIcons";

export type HierarchyDialogState = {
  kind: "project" | "folder" | "createFolder";
  id?: string;
  projectId?: string;
  parentId?: string | null;
  name: string;
};

export function HierarchyDialogModal({
  dialog,
  onChange,
  onClose,
  onSave,
}: {
  dialog: HierarchyDialogState;
  onChange: (name: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div
      className="modal-backdrop rename-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="rename-modal"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="modal-title-row">
          <h2>
            {t(
              dialog.kind === "createFolder"
                ? "Новая подпапка"
                : dialog.kind === "project"
                  ? "Переименовать проект"
                  : "Переименовать папку",
            )}
          </h2>
          <button type="button" className="modal-close" aria-label={t("Закрыть")} onClick={onClose}>
            <CloseIcon size={15} />
          </button>
        </div>
        <label htmlFor="hierarchy-name">{t("Название")}</label>
        <input
          id="hierarchy-name"
          autoFocus
          maxLength={64}
          value={dialog.name}
          onChange={(event) => onChange(event.target.value)}
        />
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            {t("Отмена")}
          </button>
          <button type="submit" className="create-button" disabled={!dialog.name.trim()}>
            {t(dialog.kind === "createFolder" ? "Создать" : "Сохранить")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function RenameChatModal({
  chat,
  draft,
  onChange,
  onClose,
  onSave,
}: {
  chat: Chat;
  draft: string;
  onChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  void chat;
  return (
    <div
      className="modal-backdrop rename-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="rename-modal"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <div className="modal-title-row">
          <div>
            <span className="modal-eyebrow">{t("ЧАТ")}</span>
            <h2>{t("Переименовать чат")}</h2>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t("Закрыть")}>
            <CloseIcon size={15} />
          </button>
        </div>
        <label htmlFor="rename-chat-title">{t("Название")}</label>
        <input
          id="rename-chat-title"
          autoFocus
          maxLength={64}
          value={draft}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
          }}
        />
        <div className="rename-counter">{draft.length}/64</div>
        <div className="modal-actions">
          <button type="button" className="cancel-button" onClick={onClose}>
            {t("Отмена")}
          </button>
          <button type="submit" className="create-button" disabled={!draft.trim()}>
            {t("Сохранить")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ProjectEditorModal({
  editor,
  projects,
  onChange,
  onEmojiChange,
  onAddFolder,
  onAddExclusion,
  accessBusy,
  onDeleteProject,
  onClose,
  onSave,
}: {
  editor: ProjectEditorDraft;
  projects: Project[];
  onChange: (next: ProjectEditorDraft) => void;
  onEmojiChange: (emoji: string) => void;
  onAddFolder: () => void;
  onAddExclusion: (directory:boolean)=>void;
  accessBusy?:boolean;
  onDeleteProject: (project: Project) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="project-edit-modal"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <div className="modal-title-row">
          <div>
            <span className="modal-eyebrow">{t("ПРОЕКТ")}</span>
            <h2>{t("Редактировать проект")}</h2>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t("Закрыть")}>
            <CloseIcon size={15} />
          </button>
        </div>
        <div className="project-edit-name">
          <EmojiPicker value={editor.emoji} onChange={onEmojiChange}/>
          <input
            autoFocus
            maxLength={48}
            value={editor.name}
            onChange={(event) => onChange({ ...editor, name: event.target.value })}
            aria-label={t("Название проекта")}
          />
        </div>

        <div className="project-edit-folders">
          <span>{t("Папки проекта")}</span>
          {editor.folders.map((folder) => (
            <div className="project-edit-folder" key={folder}>
              <FolderIcon />
              <span data-tooltip={folder}>{folder.split(/[\\/]/).filter(Boolean).pop() || folder}</span>
              <button
                type="button"
                data-tooltip={t("Убрать папку")}
                aria-label={t("Убрать папку {{value0}}", { value0: folder })}
                onClick={() =>
                  onChange({ ...editor, folders: editor.folders.filter((item) => item !== folder) })
                }
              >
                <CloseIcon size={15} />
              </button>
            </div>
          ))}
          <button type="button" className="project-edit-add" onClick={onAddFolder}>
            <FolderIcon />
            {t("Добавить папку")}
          </button>
        </div>

        <AgentAccessSettings value={editor.agentAccess} disabled={accessBusy} onChange={agentAccess=>onChange({...editor,agentAccess})}/>
        <section className="agent-access-exclusions">
          <span>{t("Excluded project files and folders")}</span>
          {(editor.agentExcludedPaths??[]).map(path=><div key={path} className="project-edit-folder">
            <FolderIcon/><span data-tooltip={path}>{path}</span>
            <button type="button" disabled={accessBusy} data-tooltip={t("Remove exclusion")} aria-label={t("Remove exclusion")} onClick={()=>onChange({...editor,agentExcludedPaths:(editor.agentExcludedPaths??[]).filter(item=>item!==path)})}><CloseIcon size={15}/></button>
          </div>)}
          <button className="project-edit-add" type="button" disabled={accessBusy} onClick={()=>onAddExclusion(false)}>{t("Exclude files")}</button>
          <button className="project-edit-add" type="button" disabled={accessBusy} onClick={()=>onAddExclusion(true)}>{t("Exclude folders")}</button>
        </section>
        <div className="project-edit-actions">
          <button
            type="button"
            className="project-edit-delete"
            onClick={() => {
              const project = projects.find((item) => item.id === editor.id);
              if (project) onDeleteProject(project);
            }}
          >
            {t("Удалить проект")}
          </button>
          <div>
            <button type="button" className="cancel-button" onClick={onClose}>
              {t("Отмена")}
            </button>
            <button
              type="submit"
              className="create-button"
              disabled={!editor.name.trim()||accessBusy}
            >
              {t("Сохранить")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function CreateProjectModal({
  name,
  emoji,
  folders,
  onNameChange,
  onEmojiChange,
  onRemoveFolder,
  onChooseFolder,
  onClose,
  onSubmit,
}: {
  name: string;
  emoji: string;
  folders: string[];
  onNameChange: (value: string) => void;
  onEmojiChange: (value: string) => void;
  onRemoveFolder: (folder: string) => void;
  onChooseFolder: () => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form className="project-modal" onSubmit={onSubmit}>
        <div className="modal-title-row">
          <div>
            <span className="modal-eyebrow">{t("ПРОЕКТ")}</span>
            <h2>{t("Новый проект")}</h2>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t("Закрыть")}>
            <CloseIcon size={15} />
          </button>
        </div>
        <label htmlFor="project-name">{t("Название")}</label>
        <div className="project-edit-name">
        <EmojiPicker value={emoji} onChange={onEmojiChange}/>
        <input
          id="project-name"
          autoFocus
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={t("Например, личный проект")}
          maxLength={48}
        />
        </div>
        <div className="project-folder-field">
          <span>{t("Папки проекта")}</span>
          <div className="project-create-folders">
            {folders.map((folder) => (
              <div className="project-edit-folder" key={folder}>
                <span data-tooltip={folder}>{folder}</span>
                <button
                  type="button"
                  aria-label={t("Убрать папку {{value0}}", { value0: folder })}
                  onClick={() => onRemoveFolder(folder)}
                >
                  <CloseIcon size={15} />
                </button>
              </div>
            ))}
          </div>
          <button type="button" onClick={onChooseFolder}>
            <FolderIcon />
            <span>{t(folders.length ? "Добавить папки" : "Выбрать папки…")}</span>
          </button>
        </div>
        <p>{t("Помощник будет работать с файлами в выбранных папках.")}</p>
        <div className="modal-actions">
          <button type="button" className="cancel-button" onClick={onClose}>
            {t("Отмена")}
          </button>
          <button type="submit" className="create-button" disabled={!name.trim() || !folders.length}>
            {t("Создать проект")}
          </button>
        </div>
      </form>
    </div>
  );
}
