import {VideoModelTuning,ApiVideoModelTuning} from "./VideoGenerationControls";
import {useVideoCapabilities} from "../../lib/video";
import { useEffect, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { balancedModelSettings } from "../../lib/modelAutoSettings";
import { invoke } from "@tauri-apps/api/core";
import { useHardwareAdvisor, assessHardware } from "../../lib/hardwareAdvisor";
import { SnapSlider } from "../ui/SnapSlider";
import { DeleteConfirmation } from "../DeleteConfirmation";
import { t } from "../../i18n";
import { useWorkspaceValue, flushPreferences, readPreference } from "../../lib/workspaceStorage";
import { modelDisplayName, contextChoices } from "../../lib/modelCatalog";
import type { ModelSetupState } from "../../lib/modelSetup";
import schema from "../../lib/modelRuntimeSchema.json";
import languages from "../../lib/modelLanguages.json";
import {
  useSpeechStatus,
  useSpeechDownload,
  startSpeechDownload,
  cancelSpeechDownload,
} from "../../lib/speechModels";
import { CatalogSelect } from "../ui/CatalogSelect";
import { AnimatedDisclosure } from "../ui/AnimatedDisclosure";
import { ApiProviderSettings, ApiSpeechSettings } from "../settings/ApiProviderSettings";
import { DEFAULT_API_PROVIDER } from "../../lib/apiPresets";
import { CompactionModelSection } from "../settings/CompactionModelSettings";
import type { ApiProviderConfig } from "../../types/workspace";
import "./ModelTuning.css";
import { ModelCompatibilityHistory } from "./ModelCompatibilityHistory";
import { LocalModelsFolderCard } from "./LocalModelsFolderCard";
import { MissingComponentsBanner } from "./MissingComponentsBanner";
import { OptionalMtpBanner } from "./OptionalMtpBanner";
type Profile = Record<string, number | string | string[]>;
type Profiles = Record<string, Profile>;
type LlamaDevice = { id: string; name: string; totalMib?: number | null; freeMib?: number | null };
import type { ResponseStyle } from "../../lib/modelPreferences";
export type { ResponseStyle, ResponseTone, ResponseEmoji } from "../../lib/modelPreferences";
export { formatResponseStylePrompt } from "../../lib/modelPreferences";

export function ModelTuning({
  setup,
  contexts,
  onContextChange,
  initialSpeech = false,
  reserveRAMGB = 7,
  onReserveChange,
  prompt = "",
  onPromptChange,
  responseStyle,
  onResponseStyleChange,
  apiProvider,
  onApiProviderChange,
}: {
  prompt?: string;
  onPromptChange?: (value: string) => void;
  responseStyle?: ResponseStyle;
  onResponseStyleChange?: (value: ResponseStyle) => void;
  apiProvider?: ApiProviderConfig;
  onApiProviderChange?: (value: ApiProviderConfig) => void;
  reserveRAMGB?: number;
  onReserveChange?: (value: number) => void;
  setup: ModelSetupState;
  contexts: Record<string, number>;
  onContextChange: (model: string, value: number) => void;
  initialSpeech?: boolean;
}) {
  const [headerTarget, setHeaderTarget] = useState<HTMLElement | null>(null),
    [automaticNotice, setAutomaticNotice] = useState("");
  useEffect(() => {
    setHeaderTarget(document.getElementById("settings-tuning-resources"));
  }, []);
  const [section, setSection] = useState(initialSpeech ? "speech" : "chat");
  const [profiles, setProfiles] = useWorkspaceValue<Profiles>("cosmocode.model-runtime.v1", {}, (value) =>
    value && typeof value === "object" ? value : {},
  );
  const [selected, setSelected] = useState(setup.models[0]?.name ?? "");
  const model = setup.models.some((model) => model.name === selected)
    ? selected
    : (setup.models[0]?.name ?? "");
  const videoModel=model.startsWith("video-gen:");
  const videoCaps=useVideoCapabilities(model,apiProvider);
  const profile = profiles[model] ?? {};
  const advisor = useHardwareAdvisor(model, true);
  const [limits, setLimits] = useState<{ threads: number } | null>(null);
  const [llamaDevices, setLlamaDevices] = useState<LlamaDevice[]>([]);
  const [speechSettings, setSpeechSettings] = useWorkspaceValue("cosmocode.speech-settings.v1", {
    model: "base",
    language: "auto",
    threads: 2,
  });
  useEffect(() => {
    void invoke<{ threads: number }>("compute_limits")
      .then(setLimits)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!setup.connected) {
      setLlamaDevices([]);
      return;
    }
    void invoke<LlamaDevice[]>("list_llama_devices")
      .then((items) => setLlamaDevices(Array.isArray(items) ? items : []))
      .catch(() => setLlamaDevices([]));
  }, [setup.connected]);
  useEffect(() => {
    const refresh = () =>
      setSpeechSettings(
        readPreference("cosmocode.speech-settings.v1", { model: "base", language: "auto", threads: 2 }),
      );
    window.addEventListener("cosmocode-speech-changed", refresh);
    return () => window.removeEventListener("cosmocode-speech-changed", refresh);
  }, [setSpeechSettings]);
  const total = limits?.threads ?? 0,
    chatMax = Math.min(256, Math.max(1, total - Math.min(speechSettings.threads, Math.max(0, total - 1))));
  const context = contexts[model] ?? 32000,
    assessment = assessHardware(
      advisor.hardware && profile.num_gpu === 0 ? { ...advisor.hardware, gpus: [] } : advisor.hardware,
      advisor.model,
      context,
    );
  const architecture = String(advisor.model?.info?.["general.architecture"] ?? "");
  const layers =
    advisor.model?.info?.[architecture + ".block_count"] ??
    (advisor.model?.info
      ? Object.entries(advisor.model.info).find(
          ([key]) => key.endsWith(".block_count") && !key.includes(".vision.") && !key.includes(".audio."),
        )?.[1]
      : undefined);
  const gpu = advisor.hardware?.gpus.some((card) => card.dedicated);
  const biggestChat = Math.max(
    1,
    ...setup.models.map((model) => Number(profiles[model.name]?.num_thread) || 0),
  );
  function resourceField(field: (typeof schema)[number]) {
    if (field.key === "num_thread")
      return {
        ...field,
        max: chatMax,
        placeholder: String(chatMax),
        help: t(
          "Доступно для чата: {{available}} из {{total}} потоков. Остальные оставлены для голосового ввода.",
          { available: chatMax, total },
        ),
      };
    if (field.key === "num_gpu")
      return { ...field, max: gpu ? Number(layers) || 0 : 0, placeholder: gpu ? "Авто" : "0" };
    if (field.key === "num_batch")
      return {
        ...field,
        max: Math.min(
          2048,
          Math.max(
            32,
            Math.floor((((advisor.hardware?.availableRAMGB ?? 0) - reserveRAMGB) * 128) / 32) * 32,
          ),
        ),
        help: "Размер пакета ограничен предварительной оценкой доступной RAM. Больший пакет требует больше временной памяти.",
      };
    return field;
  }

  function change(key: string, value: number | string[] | undefined) {
    setProfiles((current) => {
      const next = { ...current[model] };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return { ...current, [model]: next };
    });
  }
  function renderField(field: (typeof schema)[number]) {
    return field.key === "num_gpu" ? (
      <GpuSetting
        key={model + field.key}
        value={profile.num_gpu as number | undefined}
        layers={gpu && typeof layers === "number" ? Math.min(256, layers) : 0}
        onChange={(value) => change("num_gpu", value)}
      />
    ) : (
      <NumericSetting
        key={model + field.key}
        field={resourceField(field)}
        disabled={(field.key === "num_thread" && !total) || (field.key === "num_batch" && !advisor.hardware)}
        value={typeof profile[field.key] === "number" ? (profile[field.key] as number) : undefined}
        onChange={(value) => change(field.key, value)}
      />
    );
  }
  const apiConfig: ApiProviderConfig = apiProvider ?? DEFAULT_API_PROVIDER;
  const isApiMode = !!apiConfig.enabled;
  const setApiMode = (enabled: boolean) => {
    onApiProviderChange?.({ ...apiConfig, enabled });
  };

  return (
    <div className="model-tuning tuning-simplified">
      {headerTarget &&
        createPortal(
          <>
            <SectionSwitch compact section={section} onChange={setSection} />
            {!isApiMode && (
              <ResourceSummary
                threads={total}
                free={advisor.hardware?.availableRAMGB}
                reserve={reserveRAMGB}
                cores={advisor.hardware?.cores}
              />
            )}
          </>,
          headerTarget,
        )}
      <div className="tuning-top-switches">
        <SectionSwitch section={section} onChange={setSection} />
        <div
          className={`tuning-backend-switch${isApiMode ? " is-api" : ""}`}
          role="group"
          aria-label={t("Режим модели")}
        >
          <span className="tuning-backend-thumb" aria-hidden="true" />
          <button
            type="button"
            className={!isApiMode ? "active" : ""}
            onClick={() => setApiMode(false)}
          >
            {t("Локально")}
          </button>
          <button
            type="button"
            className={isApiMode ? "active" : ""}
            onClick={() => setApiMode(true)}
          >
            API
          </button>
        </div>
      </div>
      <div key={`${section}-${isApiMode ? "api" : "local"}`} className="tuning-page-content">
        {isApiMode ? (
          section === "speech" ? (
            <ApiSpeechSettings
              value={apiConfig}
              onChange={(next) => onApiProviderChange?.(next)}
            />
          ) : (
            <>
              <ApiProviderSettings
                value={apiConfig}
                onChange={(next) => onApiProviderChange?.(next)}
              />
              <ApiVideoModelTuning config={apiConfig}/>
              <div className="tuning-main-groups">
                <AnimatedDisclosure
                  title={t("Промпт и ответы")}
                  description={t("Характер, общие пожелания и стиль ответа")}
                >
                  {onResponseStyleChange && (
                    <div className="model-style-controls">
                      <div className="model-style-row">
                        <span>{t("Характер ответов")}</span>
                        <div className="model-style-pills" role="group" aria-label={t("Характер ответов")}>
                          {(
                            [
                              ["neutral", "Нейтральный"],
                              ["friendly", "Дружелюбный"],
                              ["concise", "Сухо и кратко"],
                              ["detailed", "Подробно"],
                            ] as const
                          ).map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              className={(responseStyle?.tone ?? "neutral") === value ? "active" : ""}
                              onClick={() => onResponseStyleChange({ ...responseStyle, tone: value })}
                            >
                              {t(label)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="model-style-row">
                        <span>{t("Эмодзи")}</span>
                        <div className="model-style-pills" role="group" aria-label={t("Эмодзи")}>
                          {(
                            [
                              ["default", "Как обычно"],
                              ["less", "Меньше эмодзи"],
                              ["none", "Без эмодзи"],
                            ] as const
                          ).map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              className={(responseStyle?.emoji ?? "default") === value ? "active" : ""}
                              onClick={() => onResponseStyleChange({ ...responseStyle, emoji: value })}
                            >
                              {t(label)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                  {onPromptChange && (
                    <div className="model-prompt">
                      <p>
                        {t(
                          "Общие пожелания для всех чат-моделей. Например: отвечать кратко или объяснять на примерах.",
                        )}
                      </p>
                      <textarea
                        aria-label={t("Промпт модели")}
                        rows={4}
                        maxLength={300}
                        value={prompt}
                        onChange={(event) => onPromptChange(event.target.value.slice(0, 300))}
                        placeholder={t("Напишите общие пожелания к ответам…")}
                      />
                      <small>{prompt.length}/300</small>
                    </div>
                  )}
                </AnimatedDisclosure>
                <CompactionModelSection localModels={setup.models} apiConfig={apiConfig} />
              </div>
            </>
          )
        ) : section === "speech" ? (
          <><SpeechSettings totalThreads={total} maxThreads={Math.min(256, Math.max(1, total - biggestChat))} /></>
        ) : !model ? (
          <div className="tuning-empty-row">
            <p className="tuning-empty">{t("Установите модель из каталога, чтобы настроить её.")}</p>
            <LocalModelsFolderCard onRefresh={() => setup.refresh(true)} refreshing={setup.loading} />
          </div>
        ) : (
          <>
            <section className="tuning-model-card" aria-label={t("Выбранная чат-модель")}>
              <div className="tuning-model">
                <div>
                  <h2>{t("Выбранная модель")}</h2>
                  <p>{t("Параметры сохраняются отдельно для каждого установленного варианта.")}</p>
                </div>
                <div className="tuning-model-picker-bar">
                  <CatalogSelect
                    label={t("Модель для настройки")}
                    value={model}
                    onChange={(value) => {
                      setSelected(value);
                      setAutomaticNotice("");
                    }}
                    options={setup.models.map((model) => ({
                      value: model.name,
                      label: modelDisplayName(model.name),
                    }))}
                  />
                  <LocalModelsFolderCard
                    orientation="column"
                    onRefresh={() => setup.refresh(true)}
                    refreshing={setup.loading}
                  />
                </div>
              </div>
              {!videoModel&&<div className="tuning-card-actions">
                <button
                  className="tuning-auto-button"
                  type="button"
                  disabled={!total || !advisor.hardware}
                  onClick={() => {
                    if (!advisor.hardware) return;
                    const automatic = balancedModelSettings(
                      advisor.hardware,
                      advisor.model,
                      total,
                      speechSettings.threads,
                      reserveRAMGB,
                      model,
                    );
                    setProfiles((current) => {
                      const next = {
                        ...current[model],
                        num_thread: automatic.num_thread,
                        num_batch: automatic.num_batch,
                        keep_alive: automatic.keep_alive,
                      };
                      delete (next as Profile).num_gpu;
                      return { ...current, [model]: next };
                    });
                    if (automatic.context) onContextChange(model, automatic.context);
                    setAutomaticNotice(
                      automatic.context
                        ? t("Настройки подобраны. Применятся к следующим запросам.")
                        : t(
                            "Ресурсы подобраны. Контекст сохранён: для его подбора нужны подходящие метаданные и запас памяти.",
                          ),
                    );
                  }}
                >
                  {t("Подобрать настройки")}
                </button>
                <span>{t("Сбалансированно, с запасом для системы")}</span>
                <button
                  className="tuning-reset-button"
                  type="button"
                  disabled={!Object.keys(profile).length}
                  onClick={() => {
                    setProfiles((current) => {
                      const next = { ...current };
                      delete next[model];
                      return next;
                    });
                    setAutomaticNotice("");
                  }}
                >
                  {t("Сбросить параметры")}
                </button>
              </div>}
              {automaticNotice && (
                <p className="tuning-auto-notice" role="status">
                  {automaticNotice}
                </p>
              )}
            </section>
            {(() => {
              const selectedObj = setup.models.find((item) => item.name === model);
              return selectedObj?.missingComponents?.length ? (
                <MissingComponentsBanner
                  model={model}
                  components={selectedObj.missingComponents}
                  onInstalled={() => setup.refresh(true)}
                />
              ) : selectedObj?.readiness === "text_only_missing_mmproj" ? (
                <p className="tuning-auto-notice" role="status">{t("No verified automatic vision projector is available for this model. Text chat still works. For a manually supplied GGUF projector, use the exact model weight basename followed by .mmproj.gguf in the same directory, or choose a supported model.")}</p>
              ) : null;
            })()}
            {(() => {const selectedObj=setup.models.find(item=>item.name===model);return selectedObj?.mtpStatus ? <OptionalMtpBanner model={selectedObj} runtimeReady={setup.runtimeExternalMtp && (selectedObj.mtpExternalFormat!=="nextn" || setup.runtimeExternalNextnMtp)} onInstalled={()=>setup.refresh(true)}/> : null;})()}
            {videoModel&&<VideoModelTuning key={model} model={model} capabilities={videoCaps}/>}
            {!videoModel&&<div className="tuning-main-groups" key={model}>
              <ModelCompatibilityHistory model={model} />
              <AnimatedDisclosure
                title={t("Промпт и ответы")}
                description={t("Характер, общие пожелания, стиль и длина ответа")}
              >
                {onResponseStyleChange && (
                  <div className="model-style-controls">
                    <div className="model-style-row">
                      <span>{t("Характер ответов")}</span>
                      <div className="model-style-pills" role="group" aria-label={t("Характер ответов")}>
                        {(
                          [
                            ["neutral", "Нейтральный"],
                            ["friendly", "Дружелюбный"],
                            ["concise", "Сухо и кратко"],
                            ["detailed", "Подробно"],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className={(responseStyle?.tone ?? "neutral") === value ? "active" : ""}
                            onClick={() => onResponseStyleChange({ ...responseStyle, tone: value })}
                          >
                            {t(label)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="model-style-row">
                      <span>{t("Эмодзи")}</span>
                      <div className="model-style-pills" role="group" aria-label={t("Эмодзи")}>
                        {(
                          [
                            ["default", "Как обычно"],
                            ["less", "Меньше эмодзи"],
                            ["none", "Без эмодзи"],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className={(responseStyle?.emoji ?? "default") === value ? "active" : ""}
                            onClick={() => onResponseStyleChange({ ...responseStyle, emoji: value })}
                          >
                            {t(label)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                {onPromptChange && (
                  <div className="model-prompt">
                    <p>
                      {t(
                        "Общие пожелания для всех чат-моделей. Например: отвечать кратко или объяснять на примерах.",
                      )}
                    </p>
                    <textarea
                      aria-label={t("Промпт модели")}
                      rows={4}
                      maxLength={300}
                      value={prompt}
                      onChange={(event) => onPromptChange(event.target.value.slice(0, 300))}
                      placeholder={t("Напишите общие пожелания к ответам…")}
                    />
                    <small>{prompt.length}/300</small>
                  </div>
                )}
                <AnimatedDisclosure title={t("Расширенные параметры ответа")}>
                  <>
                    {schema
                      .filter((field) => field.group === "sampling" || field.group === "repetition")
                      .map(renderField)}
                    <StopSetting
                      key={model}
                      value={profile.stop as string[] | undefined}
                      onChange={(value) => change("stop", value)}
                    />
                  </>
                </AnimatedDisclosure>
              </AnimatedDisclosure>
              <AnimatedDisclosure
                title={t("Память и контекст")}
                description={t("Размер контекста, резерв RAM и оценка расхода")}
              >
                <section className="tuning-context">
                  <div>
                    <h2>{t("Контекст новых чатов")}</h2>
                    <p>
                      {t(
                        "Верхняя граница окна. Для короткого разговора приложение использует меньше памяти.",
                      )}
                    </p>
                  </div>
                  <CatalogSelect
                    label={t("Контекст выбранной модели")}
                    value={String(contexts[model] ?? 32000)}
                    onChange={(value) => onContextChange(model, Number(value))}
                    options={contextChoices(model, true, assessment.modelContextLimit).map((value) => ({
                      value: String(value),
                      label: `${value / 1000}K`,
                    }))}
                  />
                </section>
                <section className="tuning-memory">
                  {assessment.memory ? (
                    <p>
                      {t("Оценка при выбранном контексте")}: {t("веса")}{" "}
                      {assessment.memory.weightsGB.toFixed(1)} {t("ГБ")}, {t("KV-кэш")}{" "}
                      {assessment.memory.contextGB.toFixed(1)} {t("ГБ")}, {t("служебная память")}{" "}
                      {assessment.memory.overheadGB.toFixed(1)} {t("ГБ")}. {assessment.reason}
                    </p>
                  ) : (
                    <p>
                      {t(
                        "Для точной оценки памяти нужны метаданные установленной модели. Резерв системы учитывается при запуске задач.",
                      )}
                    </p>
                  )}
                  {onReserveChange && (
                    <NumericSetting
                      field={{
                        key: "reserve_ram",
                        group: "resources",
                        label: "Резерв RAM для системы, ГБ",
                        help: "Эта память остаётся системе и другим приложениям. Модели используют доступный остаток.",
                        min: 1,
                        max: Math.max(1, Math.floor((advisor.hardware?.ramGB ?? 8) - 1)),
                        step: 1,
                        placeholder: "7",
                      }}
                      value={reserveRAMGB}
                      onChange={(value) => onReserveChange(value ?? 7)}
                    />
                  )}
                  <div className="model-style-row">
                    <div>
                      <span>{t("После ответа")}</span>
                      <p className="tuning-subhelp">
                        {t(
                          "Оставлять модель в памяти ради быстрого следующего ответа или освобождать память сразу для других задач.",
                        )}
                      </p>
                    </div>
                    <div className="model-style-pills" role="group" aria-label={t("Удержание модели в памяти")}>
                      {(
                        [
                          [0, "Освобождать сразу"],
                          [undefined, "60 с (обычно)"],
                          [300, "Держать 5 мин"],
                          [1800, "Держать 30 мин"],
                        ] as const
                      ).map(([seconds, label]) => {
                        const active =
                          seconds === undefined
                            ? profile.keep_alive === undefined || profile.keep_alive === 60
                            : profile.keep_alive === seconds;
                        return (
                          <button
                            key={String(seconds ?? "default")}
                            type="button"
                            className={active ? "active" : ""}
                            onClick={() => change("keep_alive", seconds)}
                          >
                            {t(label)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>
              </AnimatedDisclosure>
              <CompactionModelSection localModels={setup.models} apiConfig={apiConfig} />
              <AnimatedDisclosure
                title={t("Процессор и видеокарта")}
                description={t("Потоки CPU, режим GPU и загрузка модели")}
              >
                <section className="tuning-context">
                  <div>
                    <h2>{t("Устройство вычислений")}</h2>
                    <p>
                      {t(
                        "По умолчанию llama-server выбирает видеокарту автоматически и при нехватке VRAM сам подстраивает контекст и KV-кэш.",
                      )}
                    </p>
                  </div>
                  <CatalogSelect
                    label={t("Устройство вычислений")}
                    value={typeof profile.device === "string" ? profile.device : "auto"}
                    onChange={(value) => {
                      setProfiles((current) => {
                        const next = { ...(current[model] ?? {}) };
                        if (!value || value === "auto") delete next.device;
                        else next.device = value;
                        return { ...current, [model]: next };
                      });
                    }}
                    options={[
                      { value: "auto", label: t("Автоматически") },
                      ...llamaDevices.map((dev) => ({
                        value: dev.id,
                        label: dev.totalMib
                          ? `${dev.name} (${(dev.totalMib / 1024).toFixed(1)} ${t("ГБ")})`
                          : `${dev.id}: ${dev.name}`,
                      })),
                      { value: "none", label: t("Только процессор (CPU)") },
                    ]}
                  />
                </section>
                {schema.filter((field) => ["num_thread", "num_gpu"].includes(field.key)).map(renderField)}
                <AnimatedDisclosure title={t("Параметры загрузки")}>
                  <>
                    {schema
                      .filter((field) => ["num_batch", "keep_alive"].includes(field.key))
                      .map(renderField)}
                    {!setup.models.find((item) => item.name === model)?.capabilities?.includes("image-generation") && (
                      <section className="tuning-context">
                        <div>
                          <h2>{t("Точность KV-кеша")}</h2>
                          <p>{t("Авто сохраняет прежний выбор. F16 — полная точность, Q8 экономит память, смешанный Q8/Q4 экспериментален и может быть медленнее. При несовместимости используется обычный режим.")}</p>
                        </div>
                        <CatalogSelect
                          label={t("Точность KV-кеша")}
                          value={String(profile.kv_precision ?? 0)}
                          onChange={(value) => change("kv_precision", value === "0" ? undefined : Number(value))}
                          options={[
                            { value: "0", label: t("Авто") },
                            { value: "1", label: "F16" },
                            { value: "2", label: "Q8" },
                            ...((architecture === "qwen35" || profile.kv_precision === 3)
                              ? [{ value: "3", label: "Q8/Q4" }]
                              : []),
                          ]}
                        />
                      </section>
                    )}
                    {schema
                      .filter((field) => {
                        const image = setup.models.find((item) => item.name === model)?.capabilities?.includes("image-generation");
                        if (image) return field.key === "image_reuse";
                        if (field.key === "num_ubatch" || field.key === "num_slots") return true;
                        if (field.key === "speculative_mtp" || field.key === "speculative_depth")
                          return architecture === "qwen35" || Number(advisor.model?.info?.[architecture + ".nextn_predict_layers"] ?? 0) > 0 || (setup.runtimeExternalMtp && setup.models.some(item=>item.name===model && item.mtpStatus==="installed" && (item.mtpExternalFormat!=="nextn" || setup.runtimeExternalNextnMtp)));
                        return (field.key === "moe_cache" || field.key === "moe_cpu_share") &&
                          Number(advisor.model?.info?.[architecture + ".expert_count"] ?? 0) > 0;
                      })
                      .map(renderField)}
                  </>
                </AnimatedDisclosure>
              </AnimatedDisclosure>
            </div>}
          </>
        )}
      </div>
    </div>
  );
}

function NumericSetting({
  field,
  value,
  onChange,
  disabled = false,
}: {
  disabled?: boolean;
  field: (typeof schema)[number];
  value?: number;
  onChange: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value)),
    [error, setError] = useState("");
  useEffect(() => {
    setDraft(value === undefined ? "" : String(value));
    setError("");
  }, [value]);
  function commit() {
    if (draft.trim() === "") {
      setError("");
      onChange(undefined);
      return;
    }
    const next = Number(draft);
    if (
      !Number.isFinite(next) ||
      next < field.min ||
      next > field.max ||
      (field.step === 1 && !Number.isInteger(next))
    ) {
      setError(t("Допустимо от {{min}} до {{max}}", { min: field.min, max: field.max }));
      return;
    }
    setError("");
    onChange(next);
  }
  return (
    <div className="tuning-parameter">
      <div>
        <label htmlFor={"runtime-" + field.key}>{t(field.label)}</label>
        <p>{t(field.help)}</p>
        {error && <small role="alert">{error}</small>}
      </div>
      <div className="tuning-value-control">
        {!disabled && ["num_thread", "speech_threads", "gpu_layers"].includes(field.key) && (
          <SnapSlider
            label={t(field.label) + " " + t("ползунок")}
            min={field.min}
            max={field.max}
            value={Math.min(field.max, value ?? (Number(field.placeholder) || 1))}
            marks={Array.from({ length: Math.min(field.max - field.min + 1, 24) }, (_, index) =>
              field.max === field.min
                ? field.min
                : Math.round(
                    field.min +
                      (index * (field.max - field.min)) / (Math.min(field.max - field.min + 1, 24) - 1),
                  ),
            )}
            onChange={onChange}
          />
        )}
        <input
          id={"runtime-" + field.key}
          type="number"
          disabled={disabled}
          aria-label={t(field.label)}
          aria-invalid={!!error}
          min={field.min}
          max={field.max}
          step={field.step}
          value={draft}
          placeholder={t(field.placeholder)}
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
          }}
          onBlur={commit}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              setDraft(value === undefined ? "" : String(value));
              setError("");
            }
          }}
        />
      </div>
    </div>
  );
}
function StopSetting({
  value,
  onChange,
}: {
  value?: string[];
  onChange: (value: string[] | undefined) => void;
}) {
  const [draft, setDraft] = useState(value?.join("\n") ?? ""),
    [error, setError] = useState("");
  useEffect(() => setDraft(value?.join("\n") ?? ""), [value]);
  return (
    <label className="tuning-stop">
      {t("Стоп-маркеры")}
      <p>{t("Одна строка — один маркер. При его появлении генерация завершится.")}</p>
      <textarea
        rows={3}
        aria-label={t("Стоп-маркеры")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const lines = draft.split("\n").filter(Boolean);
          if (lines.length > 8 || lines.some((line) => new TextEncoder().encode(line).length > 256)) {
            setError(t("Не больше 8 маркеров по 256 байт."));
            return;
          }
          setError("");
          onChange(lines.length ? lines : undefined);
        }}
      />
      {error && <small role="alert">{error}</small>}
    </label>
  );
}
function SpeechSettings({ totalThreads, maxThreads }: { totalThreads: number; maxThreads: number }) {
  const [settings, setSettings] = useWorkspaceValue("cosmocode.speech-settings.v1", {
    model: "base",
    language: "auto",
    threads: 2,
  });
  const { status, error } = useSpeechStatus(),
    download = useSpeechDownload();
  const [remove, setRemove] = useState(false),
    [removing, setRemoving] = useState(false),
    [removeError, setRemoveError] = useState("");
  async function deleteSelected() {
    setRemoving(true);
    setRemoveError("");
    try {
      await invoke("delete_speech_model", { model: settings.model });
      if (settings.model.startsWith("hf-")) setSettings((current) => ({ ...current, model: "base" }));
      window.dispatchEvent(new Event("cosmocode-speech-changed"));
      setRemove(false);
    } catch (reason) {
      setRemoveError(String(reason));
    } finally {
      setRemoving(false);
    }
  }
  useEffect(() => {
    let alive = true;
    void flushPreferences()
      .then(() => {
        if (alive) window.dispatchEvent(new Event("cosmocode-speech-changed"));
      })
      .catch(() => {
        /* Workspace persistence reports its own error; keep the previous native configuration. */
      });
    return () => {
      alive = false;
    };
  }, [settings]);
  const model = status?.models.find((model) => model.id === settings.model);
  return (
    <section className="speech-model-settings">
      <h2>{t("Распознавание речи")}</h2>
      <p>{t("Микрофон использует выбранную модель Whisper на вашем компьютере.")}</p>
      <div className="tuning-parameter">
        <div>
          <h3>{t("Модель распознавания")}</h3>
          <p>{t("Tiny быстрее, Small точнее. Все варианты поддерживают несколько языков.")}</p>
        </div>
        <CatalogSelect
          label={t("Модель распознавания")}
          value={settings.model}
          onChange={(model) => setSettings((current) => ({ ...current, model }))}
          options={
            status?.models
              .filter((model) => !model.id.startsWith("hf-") || model.ready)
              .map((model) => ({ value: model.id, label: model.name })) ?? [
              { value: "base", label: "Whisper base" },
            ]
          }
        />
      </div>
      <div className="tuning-parameter">
        <div>
          <h3>{t("Язык распознавания")}</h3>
        </div>
        <CatalogSelect
          label={t("Язык голосового ввода")}
          value={settings.language}
          onChange={(language) => setSettings((current) => ({ ...current, language }))}
          options={[
            { value: "auto", label: t("Определять автоматически") },
            ...languages
              .filter((language) => language.code !== "yue")
              .map((language) => ({ value: language.code, label: t(language.label) })),
          ]}
        />
      </div>
      <NumericSetting
        field={{
          key: "speech_threads",
          group: "resources",
          label: "Потоки распознавания",
          help: t(
            "Доступно {{available}} из {{total}} потоков с учётом чат-моделей. Задачи делят общий бюджет CPU.",
            { available: maxThreads, total: totalThreads },
          ),
          min: 1,
          max: maxThreads,
          step: 1,
          placeholder: "2",
        }}
        disabled={!totalThreads}
        value={settings.threads}
        onChange={(threads) => setSettings((current) => ({ ...current, threads: threads ?? 2 }))}
      />
      <div className="speech-install">
        <div>
          <strong>{model ? `${(model.bytes / 1024 ** 2).toFixed(0)} ${t("МБ")}` : t("Проверяем…")}</strong>
          <span>{model?.ready ? t("Установлено") : t("Модель ещё не скачана")}</span>
        </div>
        {download?.busy ? (
          <button type="button" onClick={() => void cancelSpeechDownload()}>
            {t("Отменить загрузку")}
          </button>
        ) : model?.ready ? (
          <div className="speech-installed-actions">
            <span className="speech-ready">{t("Готово к диктовке")}</span>
            <button type="button" disabled={status?.busy} onClick={() => setRemove(true)}>
              {t("Удалить модель")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!model || !status?.runtimeReady || status?.busy}
            onClick={() => {
              if (model) void startSpeechDownload(model);
            }}
          >
            {t("Скачать модель")}
          </button>
        )}
      </div>
      {remove && (
        <DeleteConfirmation
          kind="model"
          name={model?.name ?? settings.model}
          busy={removing}
          error={removeError}
          onCancel={() => setRemove(false)}
          onConfirm={() => void deleteSelected()}
        />
      )}
      <p>
        {t(
          "Скачанные Whisper-модели из каталога также появляются в этом списке. Другим архитектурам распознавания нужен отдельный движок.",
        )}
      </p>
      {download?.busy && (
        <>
          <progress max={100} value={download.progress} aria-label={t("Загрузка модели распознавания")} />
          <p>{Math.round(download.progress)}%</p>
        </>
      )}
      {(error || download?.error) && (
        <p className="catalog-error" role="alert">
          {t("Не удалось загрузить модель распознавания. Проверьте соединение и свободное место.")}
        </p>
      )}
      {status && !status.runtimeReady && (
        <p className="catalog-error" role="alert">
          {t("Не удалось запустить голосовой ввод. Переустановите приложение.")}
        </p>
      )}
    </section>
  );
}

function SectionSwitch({
  section,
  onChange,
  compact = false,
}: {
  section: string;
  onChange: (value: string) => void;
  compact?: boolean;
}) {
  return (
    <div
      className={"tuning-sections" + (compact ? " header-section-switch" : "")}
      data-active={section}
      role="group"
      aria-label={t(compact ? "Раздел модели в верхней панели" : "Тип моделей")}
    >
      <span className="tuning-tab-indicator" aria-hidden="true" />
      <button type="button" aria-pressed={section === "chat"} onClick={() => onChange("chat")}>
        {t("Чат-модели")}
      </button>
      <button type="button" aria-pressed={section === "speech"} onClick={() => onChange("speech")}>
        {t("Голосовой ввод")}
      </button>
    </div>
  );
}
function ResourceSummary({
  threads,
  free,
  reserve,
  cores,
}: {
  threads: number;
  free?: number;
  reserve: number;
  cores?: number;
}) {
  return (
    <section className="compute-overview header-resource-summary" aria-label={t("Ресурсы компьютера")}>
      <div>
        <span>CPU</span>
        <strong>
          {threads || "…"} {t("потоков")}
        </strong>
        <small>
          {cores ?? "…"} {t("физических ядер")}
        </small>
      </div>
      <div>
        <span>{t("Свободная RAM")}</span>
        <strong>
          {free?.toFixed(1) ?? "…"} {t("ГБ")}
        </strong>
      </div>
      <div>
        <span>{t("Доступно моделям")}</span>
        <strong>
          {free === undefined ? "…" : Math.max(0, free - reserve).toFixed(1)} {t("ГБ")}
        </strong>
        <small>
          {t("Резерв системы")} {reserve} {t("ГБ")}
        </small>
      </div>
    </section>
  );
}

function GpuSetting({
  value,
  layers,
  onChange,
}: {
  value?: number;
  layers: number;
  onChange: (value: number | undefined) => void;
}) {
  const mode = value === undefined ? "auto" : value === 0 ? "cpu" : "manual";
  const options = [
    { value: "auto", label: t("Автоматически") },
    { value: "cpu", label: t("Только CPU") },
    ...(layers > 0 || mode === "manual" ? [{ value: "manual", label: t("Выбрать слои") }] : []),
  ];
  return (
    <div className="tuning-parameter tuning-gpu">
      <div>
        <h3>{t("Вычисления на GPU")}</h3>
        <p>
          {t(
            "Автоматически — llama-server распределяет слои по доступной видеопамяти. В ручном режиме указывается число слоёв, а не потоков GPU.",
          )}
        </p>
      </div>
      <div className="gpu-controls">
        <CatalogSelect
          label={t("Режим GPU")}
          value={mode}
          options={options}
          onChange={(mode) =>
            onChange(
              mode === "auto" ? undefined : mode === "cpu" ? 0 : Math.max(1, Math.round(layers * 0.75)),
            )
          }
        />
        {mode === "manual" && layers > 0 && (
          <NumericSetting
            field={{
              key: "gpu_layers",
              group: "resources",
              label: "Слои на GPU",
              help: "",
              min: 0,
              max: layers,
              step: 1,
              placeholder: "0",
            }}
            value={value}
            onChange={onChange}
          />
        )}
      </div>
    </div>
  );
}
