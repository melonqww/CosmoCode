import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { initializeWorkspace, readPreference } from "./lib/workspaceStorage";
import { setLanguage, t } from "./i18n";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
void initializeWorkspace()
  .then(async () => {
    await setLanguage(readPreference<"ru" | "en">("cosmocode-language-v1", "en"));
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  })
  .catch((reason) => {
    root.render(
      <main className="storage-startup-error" role="alert">
        <h1>{t("Не удалось открыть профиль CosmoCode")}</h1>
        <p>{t("Запись отключена. Исходные данные сохранены; пустой профиль не создаётся.")}</p>
        <pre>{String(reason)}</pre>
        <button onClick={() => window.location.reload()}>{t("Повторить")}</button>
      </main>,
    );
  });
