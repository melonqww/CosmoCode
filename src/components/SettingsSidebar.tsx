import { useTranslation } from "react-i18next";
import { t } from "../i18n";
import "./SettingsSidebar.css";
import { DownloadsCenter } from "./models/DownloadsCenter";
import type { ModelSetupState } from "../lib/modelSetup";

export type SettingsCategory = "appearance" | "model" | "catalog" | "data" | "other" | "tuning";
export const settingsSections: { id: SettingsCategory; label: string; title: string; description: string }[] =
  [
    {
      id: "appearance",
      label: "Оформление",
      title: "Оформление",
      description: "Настройте внешний вид под себя.",
    },
    {
      id: "model",
      label: "Компьютер и контекст",
      title: "Компьютер и контекст",
      description: "Подключение, память и нагрузка на компьютер.",
    },
    {
      id: "data",
      label: "Данные",
      title: "Данные CosmoCode",
      description: "Перенос, резервные копии и папка данных.",
    },
    { id: "other", label: "Другое", title: "Другое", description: "Ваши пожелания и архив чатов." },
    {
      id: "catalog",
      label: "Каталог моделей",
      title: "Каталог моделей",
      description: "Найдите модель для своих повседневных задач.",
    },
    {
      id: "tuning",
      label: "Настройка моделей",
      title: "Настройка моделей",
      description: "Ресурсы, параметры ответа и голосовой ввод.",
    },
  ];

function CategoryIcon({ category }: { category: SettingsCategory }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {category === "appearance" ? (
        <>
          <rect x="3" y="4" width="18" height="13" rx="2.5" />
          <path d="M8 21h8m-4-4v4" />
          <circle cx="12" cy="10.5" r="3" />
        </>
      ) : category === "catalog" ? (
        <>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </>
      ) : category === "data" ? (
        <>
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </>
      ) : category === "model" ? (
        <>
          <rect x="6" y="6" width="12" height="12" rx="2.5" />
          <path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4M10 10h4v4h-4z" />
        </>
      ) : (
        <>
          <path d="M4 6h16M4 12h16M4 18h16" />
          <rect x="7" y="4" width="3" height="4" rx="1" />
          <rect x="14" y="10" width="3" height="4" rx="1" />
          <rect x="8" y="16" width="3" height="4" rx="1" />
        </>
      )}
    </svg>
  );
}

export function SettingsSidebar({
  category,
  onChange,
  onBack,
  onHome,
  modelSetup,
}: {
  category: SettingsCategory;
  onChange: (category: SettingsCategory) => void;
  onBack: () => void;
  onHome: () => void;
  modelSetup: ModelSetupState;
}) {
  useTranslation();
  return (
    <aside className="sidebar settings-sidebar">
      <div className="sidebar-topline">
        <button
          type="button"
          className="settings-back-button"
          onClick={onBack}
          aria-label={t("Выйти из настроек")}
          title={t("Выйти из настроек")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m12 5-7 7 7 7M5 12h15" />
          </svg>
        </button>
        <button
          type="button"
          className="workspace-label"
          onClick={onHome}
          aria-label={t("CosmoCode — на главную")}
        >
          <span>CosmoCode</span>
        </button>
      </div>
      <h2 className="settings-sidebar-heading">{t("Настройки")}</h2>
      <nav
        className="settings-sidebar-nav"
        role="tablist"
        aria-label={t("Категории настроек")}
        aria-orientation="vertical"
        onKeyDown={(event) => {
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = settingsSections.findIndex((section) => section.id === category);
          const next =
            event.key === "Home"
              ? settingsSections[0]
              : event.key === "End"
                ? settingsSections[settingsSections.length - 1]
                : settingsSections[
                    (index + (event.key === "ArrowDown" ? 1 : settingsSections.length - 1)) %
                      settingsSections.length
                  ];
          onChange(next.id);
          document.getElementById(`settings-tab-${next.id}`)?.focus();
        }}
      >
        {[
          settingsSections.filter((section) => !["catalog", "tuning"].includes(section.id)),
          settingsSections.filter((section) => ["catalog", "tuning"].includes(section.id)),
        ].map((sections, index) => (
          <div className="settings-sidebar-group" key={index}>
            {index === 1 && <h3>{t("Модели")}</h3>}
            {sections.map((section) => (
              <button
                type="button"
                role="tab"
                key={section.id}
                id={`settings-tab-${section.id}`}
                aria-selected={category === section.id}
                aria-controls={`settings-content-${section.id}`}
                tabIndex={category === section.id ? 0 : -1}
                onClick={() => onChange(section.id)}
              >
                <CategoryIcon category={section.id} />
                <span>{t(section.label)}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <DownloadsCenter setup={modelSetup} />
    </aside>
  );
}
