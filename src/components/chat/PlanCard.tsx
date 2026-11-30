import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { AssistantText } from "./AssistantText";
import "./Planning.css";
export type PlanArtifact = { id: string; name: string };
export function PlanBookIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 6.5C9.5 4.6 6.4 4.2 3 5v14c3.4-.8 6.5-.4 9 1.5 2.5-1.9 5.6-2.3 9-1.5V5c-3.4-.8-6.5-.4-9 1.5Z" />
      <path d="M12 6.5v14M6 8.5c1.2 0 2.2.2 3 .6M6 12c1.2 0 2.2.2 3 .6M15 9.1c.8-.4 1.8-.6 3-.6M15 12.6c.8-.4 1.8-.6 3-.6" />
    </svg>
  );
}
export function PlanCard({
  plan,
  text,
  onPreview,
}: {
  plan: PlanArtifact;
  text: string;
  onPreview: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const destination = await save({
        defaultPath: plan.name,
        title: t("Скачать план"),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (destination) await invoke("export_plan_artifact", { id: plan.id, destination });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className={"plan-card " + (open ? "expanded" : "")}>
      <header>
        <span className="plan-card-label">
          <PlanBookIcon />
          {t("План")}
        </span>
        <button
          type="button"
          onClick={() => void download()}
          disabled={busy}
          aria-label={t("Скачать план")}
          data-tooltip={t("Скачать план")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" />
          </svg>
        </button>
      </header>
      <h3>{plan.name}</h3>
      <div className="plan-card-content" id={"plan-" + plan.id}>
        <AssistantText text={text} blockScope={plan.id} />
      </div>
      <footer>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={"plan-" + plan.id}
          onClick={() => setOpen((value) => !value)}
        >
          {t(open ? "Свернуть план" : "Раскрыть в чате")}
        </button>
        <button type="button" onClick={onPreview}>
          {t("Открыть справа")}
        </button>
      </footer>
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

export function PlanPreviewPanel({
  plan,
  text,
  onClose,
}: {
  plan: PlanArtifact;
  text: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const destination = await save({
        defaultPath: plan.name,
        title: t("Скачать план"),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (destination) await invoke("export_plan_artifact", { id: plan.id, destination });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="document-preview-panel plan-preview-panel" aria-label={t("Просмотр плана")}>
      <header>
        <div>
          <strong>{plan.name}</strong>
          <small>{t("План")} · Markdown</small>
        </div>
        <div className="plan-preview-actions">
          <button
            type="button"
            disabled={busy}
            aria-label={t("Скачать план")}
            data-tooltip={t("Скачать план")}
            onClick={() => void download()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" />
            </svg>
          </button>
          <button
            type="button"
            aria-label={t("Закрыть просмотр плана")}
            data-tooltip={t("Закрыть просмотр плана")}
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      </header>
      <div className="document-preview-body">
        {error && <p role="alert">{error}</p>}
        <AssistantText text={text} blockScope={plan.id} />
      </div>
    </aside>
  );
}
