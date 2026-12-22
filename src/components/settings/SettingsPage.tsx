import { CloseIcon } from "../ui/CloseIcon";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "../../i18n";
import { archiveDaysLeft } from "../../lib/chatLifecycle";
import { automaticContextWindow } from "../../lib/resourceScheduler";
import { assessHardware, type Assessment } from "../../lib/hardwareAdvisor";
import { outputBudget } from "../../lib/localInference";
import { settingsSections, type SettingsCategory } from "../SettingsSidebar";
import type { useHardwareAdvisor } from "../../lib/hardwareAdvisor";
import type { ModelSetupState } from "../../lib/modelSetup";
import { resizeTextArea } from "../../lib/workspaceHelpers";
import type { Chat, Settings } from "../../types/workspace";
import { AccentSettings } from "../AccentSettings";
import { AdapterSettings, ComponentLicenses } from "../AdapterSettings";
import { CatalogUpdateSettings } from "../CatalogUpdates";
import { CompletionSoundSettings } from "../CompletionSoundSettings";
import { HardwarePanel } from "../models/HardwareAdvice";
import { HotkeySettings } from "../HotkeySettings";
import { LanguageSelect } from "../LanguageSelect";
import { ModelCatalog } from "../models/ModelCatalog";
import { ModelSetup } from "../models/ModelSetup";
import { ModelTuning } from "../models/ModelTuning";
import { SettingsHeader } from "../SettingsHeader";
import { SnapSlider } from "../ui/SnapSlider";
import { StorageSettings } from "../StorageSettings";
import { MemorySettings } from "../MemorySettings";
import { ThemeSelect } from "../ThemeSelect";
import { ChevronIcon } from "../app/AppIcons";

export function SettingsPage({
  initialSpeech = false,
  onBackup,
  modelSetup,
  openSearch = false,
  category,
  onCategoryChange,
  advisor,
  assessment,
  hardwareWarningsEnabled,
  onToggleHardwareWarnings,
  settings,
  patchSettings,
  archivedChats,
  onRestore,
  onDeleteArchived,
}: {
  onBackup: (operation?: () => Promise<string>) => Promise<string>;
  modelSetup: ModelSetupState;
  openSearch?: boolean;
  initialSpeech?: boolean;
  category: SettingsCategory;
  onCategoryChange?: (category: SettingsCategory) => void;
  advisor: ReturnType<typeof useHardwareAdvisor>;
  assessment: Assessment;
  hardwareWarningsEnabled: boolean;
  onToggleHardwareWarnings: () => void;
  settings: Settings;
  patchSettings: (patch: Partial<Settings>) => void;
  archivedChats: Chat[];
  onRestore: (chat: Chat) => void;
  onDeleteArchived: (chat: Chat) => void;
}) {
  useTranslation();
  const searchJumpDone = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [archivesOpen, setArchivesOpen] = useState(false);
  const [deleteArchived, setDeleteArchived] = useState<Chat | null>(null);
  useEffect(() => {
    resizeTextArea(promptRef.current, 180);
  }, [settings.prompt, category]);
  const activeLocalContext =
    settings.modelContexts?.[settings.localModel ?? "qwen3.5:4b"] ?? settings.defaultContext ?? 32000;
  const initialMemoryContext = automaticContextWindow(
    0,
    outputBudget(activeLocalContext, settings.localModel ?? "qwen3.5:4b"),
    activeLocalContext,
    assessment.modelContextLimit,
  );
  const initialAssessment = assessHardware(advisor.hardware, advisor.model, initialMemoryContext);
  const activeTab = settingsSections.find((section) => section.id === category)!;
  useEffect(() => {
    if (!openSearch || category !== "model" || searchJumpDone.current) return;
    const frame = requestAnimationFrame(() => {
      searchJumpDone.current = true;
      document
        .getElementById("search-settings-title")
        ?.closest<HTMLElement>(".search-settings")
        ?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [openSearch, category]);

  return (
    <div
      className={
        "settings-layout settings-redesign " + (category === "catalog" ? "catalog-settings-layout" : "")
      }
    >
      <div className="settings-content">
        <SettingsHeader
          key={`heading-${category}`}
          title={t(activeTab.title)}
          description={t(activeTab.description)}
          actions={category === "tuning" ? <div id="settings-tuning-resources" /> : undefined}
        />
        <div
          key={category}
          id={`settings-content-${category}`}
          role="tabpanel"
          aria-labelledby={`settings-tab-${category}`}
          className="settings-category-panel"
        >
          {category === "appearance" && (
            <>
              <section className="setting-row">
                <div>
                  <h2>{t("Язык")}</h2>
                  <p>{t("Выберите язык приложения.")}</p>
                </div>
                <LanguageSelect />
              </section>
              <section className="setting-row">
                <div>
                  <h2>{t("Тема")}</h2>
                  <p>{t("Выберите оформление приложения.")}</p>
                </div>
                <ThemeSelect value={settings.theme} onChange={(theme) => patchSettings({ theme })} />
              </section>
              <CompletionSoundSettings
                value={settings.completionSound}
                onChange={(completionSound) => patchSettings({ completionSound })}
              />
              <AccentSettings
                primary={settings.accentColor}
                secondary={settings.secondaryAccentColor}
                skill={settings.skillAccentColor}
                onChange={patchSettings}
              />
            </>
          )}
          {category === "model" && (
            <>
              <ModelSetup setup={modelSetup} />
              <HardwarePanel
                hardware={advisor.hardware}
                assessment={initialAssessment}
                automatic
                loading={advisor.loading}
                error={advisor.error}
                warningsEnabled={hardwareWarningsEnabled}
                onToggleWarnings={onToggleHardwareWarnings}
              />
              <section className="resource-policy-setting">
                <div>
                  <h2>{t("Свободная память для компьютера")}</h2>
                  <p>{t("Задачи ждут, если свободной RAM меньше запаса.")}</p>
                </div>
                <div className="resource-reserve-control">
                  <strong>
                    {settings.reserveRAMGB ?? 7} {t("ГБ")}
                  </strong>
                  <SnapSlider
                    value={settings.reserveRAMGB ?? 7}
                    min={1}
                    max={32}
                    marks={[1, 2, 4, 6, 7, 8, 12, 16, 24, 32]}
                    label={t("Запас оперативной памяти")}
                    onChange={(value) => patchSettings({ reserveRAMGB: value })}
                  />
                </div>
              </section>
              <AdapterSettings />
            </>
          )}
          {category === "catalog" && (
            <ModelCatalog
              setup={modelSetup}
              onOpenEngineSettings={() => onCategoryChange?.("model")}
            />
          )}
          {category === "tuning" && (
            <ModelTuning
              prompt={settings.prompt}
              onPromptChange={(prompt) => patchSettings({ prompt })}
              responseStyle={settings.responseStyle}
              onResponseStyleChange={(responseStyle) => patchSettings({ responseStyle })}
              apiProvider={settings.apiProvider}
              onApiProviderChange={(apiProvider) => patchSettings({ apiProvider })}
              reserveRAMGB={settings.reserveRAMGB ?? 7}
              onReserveChange={(value) => patchSettings({ reserveRAMGB: value })}
              setup={modelSetup}
              initialSpeech={initialSpeech}
              contexts={settings.modelContexts ?? {}}
              onContextChange={(model, value) => patchSettings({ modelContexts: { [model]: value } })}
            />
          )}
          {category === "other" && (
            <>
              <section className="setting-row">
                <div>
                  <h2>{t("Уведомления")}</h2>
                  <p>{t("Сообщать, когда ответ готов.")}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Уведомления о завершении чатов")}
                  aria-checked={settings.notifications}
                  className={`toggle ${settings.notifications ? "on" : ""}`}
                  onClick={() => patchSettings({ notifications: !settings.notifications })}
                >
                  <span />
                </button>
              </section>
              <section className="setting-row">
                <div>
                  <h2>{t("Сворачивать в трей при закрытии")}</h2>
                  <p>
                    {t(
                      "При нажатии на крестик окно скрывается в область уведомлений, чтобы автоматизации и фоновые задачи продолжали работать.",
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Сворачивать в трей при закрытии")}
                  aria-checked={settings.minimizeToTray !== false}
                  className={`toggle ${settings.minimizeToTray !== false ? "on" : ""}`}
                  onClick={() => patchSettings({ minimizeToTray: settings.minimizeToTray === false })}
                >
                  <span />
                </button>
              </section>
              <section className="setting-row">
                <div>
                  <h2>{t("Подсказка о ссылках")}</h2>
                  <p>{t("Показывать справку при добавлении ссылок.")}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Показывать подсказку о ссылках")}
                  aria-checked={settings.linkHelpEnabled !== false}
                  className={"toggle " + (settings.linkHelpEnabled !== false ? "on" : "")}
                  onClick={() => patchSettings({ linkHelpEnabled: settings.linkHelpEnabled === false })}
                >
                  <span />
                </button>
              </section>
              <MemorySettings settings={settings} patchSettings={patchSettings} />
              <section className="setting-row">
                <div>
                  <h2>{t("Память Obsidian")}</h2>
                  <p>
                    {settings.obsidianVaultPath
                      ? t("Модели автоматически подтягивают релевантные заметки из подключённого Vault.")
                      : t(
                          "Подключите папку Vault в разделе «Хранилище → Obsidian», чтобы модели могли использовать заметки как память.",
                        )}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Память Obsidian")}
                  aria-checked={settings.obsidianMemoryEnabled !== false}
                  className={"toggle " + (settings.obsidianMemoryEnabled !== false ? "on" : "")}
                  onClick={() =>
                    patchSettings({ obsidianMemoryEnabled: settings.obsidianMemoryEnabled === false })
                  }
                >
                  <span />
                </button>
              </section>
              <CatalogUpdateSettings />
              <HotkeySettings hotkeys={settings.hotkeys} onChange={(hotkeys) => patchSettings({ hotkeys })} />
              <section className="archive-setting">
                <button
                  className="archive-heading"
                  onClick={() => setArchivesOpen((open) => !open)}
                  aria-expanded={archivesOpen}
                >
                  <span>
                    <h2>{t("Архивированные чаты")}</h2>
                    <small>
                      {archivedChats.length} {t(" чатов")}
                    </small>
                  </span>
                  <ChevronIcon />
                </button>
                {archivesOpen && (
                  <div className="archive-list">
                    <p className="archive-retention-note">
                      {t("Архивные чаты удаляются автоматически через 20 дней.")}
                    </p>
                    {archivedChats.length === 0 ? (
                      <p>{t("Архив пуст.")}</p>
                    ) : (
                      archivedChats.map((chat) => (
                        <div className="archived-chat" key={chat.id}>
                          <div className="archived-chat-name">
                            <span className="truncate">{chat.title}</span>
                            <small>
                              {t("Удаление через")} {archiveDaysLeft(chat)} {t(" дн.")}
                            </small>
                          </div>
                          <button onClick={() => onRestore(chat)}>{t("Вернуть")}</button>
                          <button className="archive-delete" onClick={() => setDeleteArchived(chat)}>
                            {t("Удалить")}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </section>
            </>
          )}
          {category === "data" && <StorageSettings onBackup={onBackup} />}
        </div>
        <footer className="settings-footnote">
          <span>{t("CosmoCode")}</span>
          <ComponentLicenses />
        </footer>
      </div>
      {deleteArchived && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDeleteArchived(null);
          }}
        >
          <div
            className="rename-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t("Удалить архивированный чат")}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDeleteArchived(null);
            }}
          >
            <div className="modal-title-row">
              <h2>{t("Удалить чат?")}</h2>
              <button
                type="button"
                className="modal-close"
                onClick={() => setDeleteArchived(null)}
                aria-label={t("Закрыть")}
              >
                <CloseIcon size={15} />
              </button>
            </div>
            <p className="delete-chat-description">
              {t("Удалить чат «{{name}}» и все его сообщения навсегда?", { name: deleteArchived.title })}
            </p>
            <div className="modal-actions">
              <button type="button" autoFocus onClick={() => setDeleteArchived(null)}>
                {t("Отмена")}
              </button>
              <button
                type="button"
                className="archive-confirm-delete"
                onClick={() => {
                  onDeleteArchived(deleteArchived);
                  setDeleteArchived(null);
                }}
              >
                {t("Удалить")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
