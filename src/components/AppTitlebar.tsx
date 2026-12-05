import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "react-i18next";
import { t } from "../i18n";
import { AppUpdatePill } from "./AppUpdatePill";
import "./AppTitlebar.css";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function AppTitlebar() {
  useTranslation();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let active = true;
    const sync = () => {
      void win
        .isMaximized()
        .then((val) => {
          if (active) setMaximized(val);
        })
        .catch(() => {});
    };
    sync();
    const unlistenPromise = win.onResized(sync);
    return () => {
      active = false;
      void unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  function minimize() {
    if (!isTauri()) return;
    void getCurrentWindow().minimize().catch(() => {});
  }

  function toggleMaximize() {
    if (!isTauri()) return;
    void getCurrentWindow().toggleMaximize().catch(() => {});
  }

  function closeWindow() {
    if (!isTauri()) return;
    void getCurrentWindow().close().catch(() => {});
  }

  return (
    <header className="app-titlebar" data-tauri-drag-region>
      <div className="app-titlebar-left">
        <div className="app-titlebar-brand" data-tauri-drag-region>
          <img src="/favicon.png" alt="" draggable={false} />
          <span>CosmoCode</span>
        </div>
        <AppUpdatePill />
      </div>
      <div
        className="app-titlebar-drag"
        data-tauri-drag-region
        onDoubleClick={toggleMaximize}
      />
      <div className="app-titlebar-controls">
        <button
          type="button"
          className="app-titlebar-btn"
          aria-label={t("Свернуть окно")}
          onClick={minimize}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M1.5 6h9" />
          </svg>
        </button>
        <button
          type="button"
          className="app-titlebar-btn"
          aria-label={maximized ? t("Восстановить окно") : t("Развернуть окно")}
          onClick={toggleMaximize}
        >
          {maximized ? (
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <rect x="2" y="3.5" width="6.5" height="6.5" />
              <path d="M3.5 3.5V2h6.5v6.5H8.5" />
            </svg>
          ) : (
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="app-titlebar-btn close"
          aria-label={t("Закрыть окно")}
          onClick={closeWindow}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2 2l8 8M10 2L2 10" />
          </svg>
        </button>
      </div>
    </header>
  );
}
