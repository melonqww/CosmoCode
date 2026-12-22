import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { getModelsFolderPath, openModelsFolder } from "../../lib/sdEngine";
import "./LocalModelsFolderCard.css";

export function LocalModelsFolderCard({
  onRefresh,
  refreshing = false,
  orientation = "row",
}: {
  onRefresh: () => void | Promise<void>;
  refreshing?: boolean;
  orientation?: "row" | "column";
}) {
  const [folderPath, setFolderPath] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void getModelsFolderPath()
      .then((p) => {
        if (alive && typeof p === "string") setFolderPath(p);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function handleOpen() {
    setError("");
    try {
      await openModelsFolder();
    } catch (reason) {
      setError(String(reason));
    }
  }

  const folderTooltip = folderPath
    ? t("Папка локальных моделей ({{path}}) — скопируйте сюда .gguf, .safetensors или .ckpt", {
        path: folderPath,
      })
    : t("Открыть папку локальных моделей (.gguf, .safetensors, .ckpt)");

  return (
    <div
      className={`local-models-folder-compact orientation-${orientation}`}
      aria-label={t("Папка локальных моделей")}
    >
      <button
        type="button"
        className="local-models-icon-btn"
        onClick={() => void handleOpen()}
        aria-label={t("Открыть папку моделей")}
        data-tooltip={folderTooltip}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
        </svg>
      </button>
      <button
        type="button"
        className={"local-models-icon-btn" + (refreshing ? " spinning" : "")}
        disabled={refreshing}
        onClick={() => void onRefresh()}
        aria-label={t("Обновить список")}
        data-tooltip={t("Обновить список локальных моделей")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      </button>
      {error && (
        <span className="local-models-folder-error" role="alert" data-tooltip={error}>
          !
        </span>
      )}
    </div>
  );
}
