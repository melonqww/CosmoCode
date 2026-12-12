import { CloseIcon } from "./ui/CloseIcon";
import { t } from "../i18n";
import { useEffect, useId, useRef, useState } from "react";

import { createPortal } from "react-dom";

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DisclosureIcon } from "./ui/Icons";

const sources = [
  {
    name: "KaTeX / mhchem",
    purpose: "Математические и химические формулы",
    meta: "MIT · Apache-2.0 (mhchem)",
    url: "https://katex.org",
  },
  {
    name: "Whisper.cpp / Whisper base",
    purpose: "Голосовой ввод",
    meta: "MIT",
    url: "https://github.com/ggml-org/whisper.cpp",
  },
  {
    name: "Microsoft WebView2",
    purpose: "Создание PDF",
    meta: "Системный компонент",
    url: "https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/print",
  },
  {
    name: "Mozilla PDF.js",
    purpose: "Чтение PDF",
    meta: "Apache-2.0",
    url: "https://github.com/mozilla/pdf.js",
  },
  {
    name: "Mammoth",
    purpose: "Чтение документов Word",
    meta: "BSD-2-Clause",
    url: "https://github.com/mwilliamson/mammoth.js",
  },
  {
    name: "JSZip / fast-xml-parser",
    purpose: "Чтение презентаций",
    meta: "MIT",
    url: "https://github.com/NaturalIntelligence/fast-xml-parser",
  },
  { name: "docx", purpose: "Создание документов Word", meta: "MIT", url: "https://github.com/dolanmiu/docx" },
  { name: "ExcelJS", purpose: "Чтение и создание Excel", meta: "MIT", url: "https://github.com/exceljs/exceljs" },
  { name: "fast-formula-parser", purpose: "Вычисление формул Excel", meta: "MIT", url: "https://github.com/LesterLyu/fast-formula-parser" },
  {
    name: "PptxGenJS",
    purpose: "Создание презентаций",
    meta: "MIT",
    url: "https://github.com/gitbrent/PptxGenJS",
  },
  {
    name: "Marked",
    purpose: "Оформление текста документов",
    meta: "MIT",
    url: "https://github.com/markedjs/marked",
  },
  {
    name: "Filesystem MCP",
    purpose: "Чтение и редактирование файлов",
    meta: "Apache-2.0 / MIT",
    url: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    name: "ripgrep",
    purpose: "Быстрый поиск по коду",
    meta: "MIT / Unlicense",
    url: "https://github.com/BurntSushi/ripgrep",
  },
  {
    name: "Mozilla Readability",
    purpose: "Чтение сайтов",
    meta: "Apache-2.0",
    url: "https://github.com/mozilla/readability",
  },
];

type Provider = "free" | "tavily" | "brave";
type KeyProvider = "tavily" | "brave";
type SearchConfig = {
  search_provider: Provider;
  brave_storage_allowed: boolean;
  searxng_url: string;
  free_use_searxng: boolean;
  free_use_open_apis: boolean;
  files: boolean;
  code: boolean;
  web: boolean;
  pages: boolean;
  pdf: boolean;
  docx: boolean;
  pptx: boolean;
  xlsx: boolean;
};
type SearchData = { config: SearchConfig; tavilyConfigured: boolean; braveConfigured: boolean };
const providers: { id: Provider; name: string; description: string; keyUrl?: string; termsUrl?: string }[] = [
  {
    id: "free",
    name: "Бесплатный поиск (без ключа)",
    description: "SearXNG и открытые официальные API",
  },
  {
    id: "tavily",
    name: "Tavily",
    description: "Сайты, новости и изображения",
    keyUrl: "https://app.tavily.com/",
    termsUrl: "https://www.tavily.com/terms",
  },
  {
    id: "brave",
    name: "Brave Search API",
    description: "Сайты, новости и изображения",
    keyUrl: "https://api-dashboard.search.brave.com/",
    termsUrl: "https://api-dashboard.search.brave.com/documentation/resources/terms-of-service",
  },
];
function ExternalArrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 17 17 7M7 7h10v10" />
    </svg>
  );
}
function SearchSettings() {
  const [data, setData] = useState<SearchData | null>(null);
  const [expanded, setExpanded] = useState<Provider | null>(null);
  const [keys, setKeys] = useState<Record<KeyProvider, string>>({ tavily: "", brave: "" });
  const [searxngUrl, setSearxngUrl] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const lock = useRef(false),
    mounted = useRef(false);
  const disclosureId = useId();
  useEffect(() => {
    let disposed = false;
    mounted.current = true;
    invoke<SearchData>("adapter_settings")
      .then((value) => {
        if (!disposed) {
          setData(value);
          setSearxngUrl(value.config.searxng_url ?? "");
        }
      })
      .catch(() => {
        if (!disposed) setError(t("Не удалось загрузить настройки поиска."));
      });
    return () => {
      disposed = true;
      mounted.current = false;
    };
  }, []);
  async function run(action: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const message = await action();
      const fresh = await invoke<SearchData>("adapter_settings");
      if (mounted.current) {
        setData(fresh);
        setNotice(message);
      }
    } catch {
      if (mounted.current) {
        setError(t("Не удалось сохранить подключение. Проверьте формат ключа и повторите попытку."));
        try {
          setData(await invoke<SearchData>("adapter_settings"));
        } catch {}
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function select(provider: Provider) {
    await run(async () => {
      const fresh = await invoke<SearchData>("adapter_settings");
      await invoke("save_adapter_settings", {
        settings: { ...fresh.config, search_provider: provider, web: true },
      });
      return t("Готово. Следующий запрос использует этот поиск.");
    });
  }
  async function save(provider: KeyProvider, remove = false) {
    await run(async () => {
      await invoke("save_search_key", { provider, key: remove ? "" : keys[provider] });
      if (mounted.current) setKeys((value) => ({ ...value, [provider]: "" }));
      if (!remove) {
        const fresh = await invoke<SearchData>("adapter_settings");
        await invoke("save_adapter_settings", {
          settings: { ...fresh.config, search_provider: provider, web: true },
        });
      }
      return remove
        ? t("Ключ удалён. Для поиска подключите выбранный сервис.")
        : t("Ключ сохранён. Поиск доступен со следующего сообщения.");
    });
  }
  async function updateFreeSettings(patch: Partial<Pick<SearchConfig, "searxng_url" | "free_use_searxng" | "free_use_open_apis">>) {
    await run(async () => {
      const fresh = await invoke<SearchData>("adapter_settings");
      const next = { ...fresh.config, ...patch, search_provider: "free" as const, web: true };
      await invoke("save_adapter_settings", { settings: next });
      if (mounted.current && patch.searxng_url !== undefined) {
        setSearxngUrl(next.searxng_url);
      }
      return t("Настройки бесплатного поиска сохранены.");
    });
  }
  async function storageAllowed(value: boolean) {
    await run(async () => {
      const fresh = await invoke<SearchData>("adapter_settings");
      await invoke("save_adapter_settings", { settings: { ...fresh.config, brave_storage_allowed: value } });
      return value ? t("Подтверждение сохранено.") : t("Поиск Brave отключён.");
    });
  }
  async function open(url: string) {
    try {
      await openUrl(url);
    } catch {
      setError(t("Не удалось открыть сайт в браузере."));
    }
  }
  return (
    <section className="search-settings" aria-labelledby="search-settings-title">
      <header className="search-settings-heading">
        <h2 id="search-settings-title">{t("Поиск в интернете")}</h2>
      </header>
      <p className="search-intro">{t("Подключите сервис, чтобы помощник мог искать ответы в интернете.")}</p>
      <div className="search-provider-list">
        {providers.map((provider) => {
          const isFree = provider.id === "free";
          const selected = (data?.config.search_provider ?? "free") === provider.id;
          const freeReady =
            ((data?.config.free_use_searxng ?? true) && Boolean(data?.config.searxng_url?.trim())) || (data?.config.free_use_open_apis ?? true);
          const configured = isFree
            ? freeReady
            : provider.id === "tavily"
              ? data?.tavilyConfigured
              : data?.braveConfigured;
          const allowed = isFree || provider.id === "tavily" || data?.config.brave_storage_allowed === true;
          const ready = Boolean(configured && allowed),
            isOpen = expanded === provider.id,
            id = disclosureId + "-" + provider.id;
          const key = isFree ? "" : keys[provider.id as KeyProvider].trim(),
            valid = !isFree && key.length >= 8 && (provider.id !== "tavily" || key.startsWith("tvly-"));
          return (
            <section
              className="search-provider-card"
              key={provider.id}
              data-open={isOpen}
              data-selected={selected && ready && data?.config.web}
            >
              <button
                className="search-provider-trigger"
                type="button"
                aria-expanded={isOpen}
                aria-controls={id}
                onClick={() => setExpanded(isOpen ? null : provider.id)}
              >
                <span className="search-provider-title">
                  <strong>{t(provider.name)}</strong>
                  <small>{t(provider.description)}</small>
                </span>
                <span className="search-provider-status">
                  {selected && ready && data?.config.web
                    ? t("Выбран")
                    : isFree
                      ? ready
                        ? t("Готов к работе")
                        : t("Отключён")
                      : ready
                        ? t("Ключ сохранён")
                        : configured
                          ? t("Нужно подтверждение")
                          : t("Нет ключа")}
                </span>
                <DisclosureIcon className="search-provider-chevron" direction="right" />
              </button>
              <div className="search-provider-body">
                <div id={id} inert={!isOpen}>
                  <div className="search-provider-content">
                    {isFree ? (
                      <>
                        <div className="search-storage">
                          <div>
                            <strong>{t("SearXNG (свой или разрешённый сервер)")}</strong>
                            <p>
                              {t(
                                "Укажите URL сервера с разрешённым доступом к JSON API, например http://127.0.0.1:8888.",
                              )}
                            </p>
                          </div>
                          <button
                            type="button"
                            className={"toggle" + ((data?.config.free_use_searxng ?? true) ? " on" : "")}
                            role="switch"
                            aria-label={t("Использовать SearXNG")}
                            aria-checked={data?.config.free_use_searxng !== false}
                            disabled={busy || !data}
                            onClick={() =>
                              void updateFreeSettings({
                                free_use_searxng: !(data?.config.free_use_searxng ?? true),
                              })
                            }
                          >
                            <span />
                          </button>
                        </div>
                        {(data?.config.free_use_searxng ?? true) && (
                          <>
                            <label className="search-key-label" htmlFor={id + "-searxng-url"}>
                              {t("URL сервера SearXNG")}
                              {data?.config.searxng_url && <small>{t("Свой сервер")}</small>}
                            </label>
                            <input
                              className="search-key-input"
                              id={id + "-searxng-url"}
                              type="url"
                              autoComplete="off"
                              spellCheck={false}
                              maxLength={512}
                              placeholder="http://127.0.0.1:8888"
                              value={searxngUrl}
                              disabled={busy || !data}
                              onChange={(event) => setSearxngUrl(event.target.value)}
                            />
                          </>
                        )}
                        <div className="search-storage">
                          <div>
                            <strong>{t("Открытые официальные API без ключей")}</strong>
                            <p>
                              {t(
                                "Wikipedia, GDELT, Hacker News, GitHub, Stack Overflow и Wikimedia Commons. Доступность и лимиты зависят от сервиса.",
                              )}
                            </p>
                          </div>
                          <button
                            type="button"
                            className={"toggle" + ((data?.config.free_use_open_apis ?? true) ? " on" : "")}
                            role="switch"
                            aria-label={t("Использовать открытые официальные API")}
                            aria-checked={data?.config.free_use_open_apis !== false}
                            disabled={busy || !data}
                            onClick={() =>
                              void updateFreeSettings({
                                free_use_open_apis: !(data?.config.free_use_open_apis ?? true),
                              })
                            }
                          >
                            <span />
                          </button>
                        </div>
                        <div className="search-provider-actions">
                          <button
                            type="button"
                            className="search-action-primary"
                            disabled={busy || !data || !freeReady}
                            onClick={() => void updateFreeSettings({ searxng_url: searxngUrl })}
                          >
                            {selected ? t("Сохранить настройки") : t("Сохранить и использовать")}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="search-provider-links">
                          <button type="button" onClick={() => void open(provider.keyUrl!)}>
                            {t("Получить ключ")}
                            <ExternalArrow />
                          </button>
                          <button type="button" onClick={() => void open(provider.termsUrl!)}>
                            {t("Условия сервиса")}
                            <ExternalArrow />
                          </button>
                        </div>
                        {provider.id === "brave" && (
                          <div className="search-storage">
                            <div>
                              <strong>{t("Тариф разрешает хранение результатов")}</strong>
                              <p>
                                {t(
                                  "Для сохранения найденных ссылок и выдержек в чате нужен тариф Brave с правом хранения (storage rights).",
                                )}
                              </p>
                              <button
                                type="button"
                                className="search-text-link"
                                onClick={() => void open("https://brave.com/search/api/")}
                              >
                                {t("Уточнить условия")}
                                <ExternalArrow />
                              </button>
                            </div>
                            <button
                              type="button"
                              className={"toggle" + (data?.config.brave_storage_allowed ? " on" : "")}
                              role="switch"
                              aria-label={t("Мой тариф Brave разрешает хранение результатов")}
                              aria-checked={data?.config.brave_storage_allowed === true}
                              disabled={busy || !data}
                              onClick={() => void storageAllowed(!data?.config.brave_storage_allowed)}
                            >
                              <span />
                            </button>
                          </div>
                        )}
                        <label className="search-key-label" htmlFor={id + "-key"}>
                          {t("API-ключ")}
                          {configured && <small>{t("Ключ сохранён")}</small>}
                        </label>
                        <input
                          className="search-key-input"
                          id={id + "-key"}
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={512}
                          placeholder={
                            configured
                              ? t("Введите новый ключ для замены")
                              : provider.id === "tavily"
                                ? "tvly-…"
                                : t("Ключ из кабинета Brave")
                          }
                          value={keys[provider.id as KeyProvider]}
                          disabled={busy || !data}
                          onChange={(event) =>
                            setKeys((value) => ({ ...value, [provider.id as KeyProvider]: event.target.value }))
                          }
                        />
                        <div className="search-provider-actions">
                          <button
                            type="button"
                            className="search-action-primary"
                            disabled={busy || !data || !valid || !allowed}
                            onClick={() => void save(provider.id as KeyProvider)}
                          >
                            {t("Сохранить и использовать")}
                          </button>
                          {ready && (!selected || !data?.config.web) && (
                            <button type="button" disabled={busy} onClick={() => void select(provider.id)}>
                              {t("Использовать сохранённый")}
                            </button>
                          )}
                          {configured && (
                            <button
                              type="button"
                              className="search-action-delete"
                              disabled={busy}
                              onClick={() => void save(provider.id as KeyProvider, true)}
                            >
                              {t("Удалить ключ")}
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>
          );
        })}
      </div>
      <p className="search-privacy-note">
        {t(
          "Открытые API работают без ключей. Для SearXNG нужен URL разрешённого сервера. Также можно подключить личный ключ Tavily или Brave.",
        )}
      </p>
      {error && (
        <p className="adapter-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="search-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
export function AdapterSettings() {
  return (
    <section className="adapter-settings" aria-label={t("Поиск в интернете")}>
      <SearchSettings />
    </section>
  );
}

export function ComponentLicenses() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="component-licenses-link"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t("Лицензии компонентов")}
      </button>
      {open && <ComponentLicensesModal onClose={() => setOpen(false)} />}
    </>
  );
}

function ComponentLicensesModal({ onClose }: { onClose: () => void }) {
  const [error, setError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  async function openSource(url: string) {
    try {
      await openUrl(url);
    } catch {
      setError(t("Не удалось открыть сайт компонента."));
    }
  }
  return createPortal(
    <div
      className="modal-backdrop component-licenses-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="rename-modal component-licenses-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Tab") {
            const controls = [...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled),a[href]")];
            const index = controls.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && index <= 0) {
              event.preventDefault();
              controls[controls.length - 1]?.focus();
            } else if (!event.shiftKey && (index < 0 || index === controls.length - 1)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <div className="modal-title-row">
          <h2 id={titleId}>{t("Лицензии компонентов")}</h2>
          <button
            type="button"
            className="modal-close"
            aria-label={t("Закрыть лицензии компонентов")}
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <div className="component-licenses-content">
          <div className="adapter-credit-list">
            {sources.map((source) => (
              <div className="adapter-credit" key={source.name}>
                <div>
                  <a
                    href={source.url}
                    onClick={(event) => {
                      event.preventDefault();
                      void openSource(source.url);
                    }}
                  >
                    {source.name}
                    <ExternalArrow />
                  </a>
                  <p>{t(source.purpose)}</p>
                </div>
                <small>{t(source.meta)}</small>
              </div>
            ))}
          </div>
        </div>
        <p className="component-licenses-note">
          {t("Спасибо авторам открытых библиотек. Полные лицензии и уведомления включены в приложение.")}
        </p>
        {error && (
          <p className="adapter-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
