import {VideoGenerationControls} from "../models/VideoGenerationControls";
import {useVideoCapabilities,isVideoApi,useVideoSettings} from "../../lib/video";
import { ImageSpeedValue } from "../models/ImageSpeedValue";
import { measuredImageSpeed } from "../../lib/modelSpeed";
import { ApiModelPrice } from "../models/ApiModelPrice";
import { ModelCapabilityIcons } from "../models/ModelCapabilityIcons";
import { chatModel } from "../../lib/chatModel";
import { ModelSpeedValue } from "../models/ModelSpeedValue";
import { useEffect, useState, type ComponentProps, type Dispatch, type RefObject, type SetStateAction } from "react";
import { t } from "../../i18n";
import type { Chat, ModelModalities, Settings } from "../../types/workspace";
import { formatApiModelName, modelDisplayName } from "../../lib/modelCatalog";
import {
  loadRegistryModalities,
  resolveApiModelModalities,
  resolveLocalModelModalities,
} from "../../lib/modelModalities";
import { modelSpeed, speedSettings } from "../../lib/modelSpeed";
import type { useModelSetup } from "../../lib/modelSetup";
import type { useModelSpeeds } from "../../lib/useModelSpeeds";
import { HardwareBadge } from "../models/HardwareAdvice";
import { ThinkingControls } from "../models/ThinkingControls";
import { ImageGenerationControls } from "../models/ImageGenerationControls";
import {AudioGenerationControls} from "../models/AudioGenerationControls";
import {apiAudioKind} from "../../lib/audio/apiCapabilities";
import {useAudioCapabilities,useAudioSettings} from "../../lib/audio";
import {
  formatImageSettingsBadge,
  useImageGenerationSettings,
  useImageModelCapabilities,
} from "../../lib/imageGeneration";
import { useSdRuntimeStatus } from "../../lib/sdEngine";
import "../models/ModelTuning.css";
import { getEnabledApiModels } from "../../lib/apiPresets";

type HardwareAssessment = ComponentProps<typeof HardwareBadge>["assessment"];
type ThinkingPreferences = NonNullable<ComponentProps<typeof ThinkingControls>["sharedPreferences"]>;

type ModelPickerProps = {
  modelPickerRef: RefObject<HTMLDivElement | null>;
  modelMenuOpen: boolean;
  setModelMenuOpen: Dispatch<SetStateAction<boolean>>;
  modelMenuTab: "local" | "api";
  setModelMenuTab: Dispatch<SetStateAction<"local" | "api">>;
  apiModelSearch: string;
  setApiModelSearch: Dispatch<SetStateAction<string>>;
  selectedChat: Chat | null;
  settings: Settings;
  activeThinkingBadge: string | null;
  modelSetup: ReturnType<typeof useModelSetup>;
  speedCache: ReturnType<typeof useModelSpeeds>;
  contextLimit: number;
  hardwareAssessment: HardwareAssessment;
  thinkingPrefs: ThinkingPreferences;
  setThinkingPrefs: Dispatch<SetStateAction<ThinkingPreferences>>;
  onSelectModel: (display: string, localModel: string) => void;
  onOpenApiSettings: () => void;
  onOpenCatalog: () => void;
};

export function ModelPicker({
  modelPickerRef,
  modelMenuOpen,
  setModelMenuOpen,
  modelMenuTab,
  setModelMenuTab,
  apiModelSearch,
  setApiModelSearch,
  selectedChat,
  settings,
  activeThinkingBadge,
  modelSetup,
  speedCache,
  contextLimit,
  hardwareAssessment,
  thinkingPrefs,
  setThinkingPrefs,
  onSelectModel,
  onOpenApiSettings,
  onOpenCatalog,
}: ModelPickerProps) {
  const activeModelId = chatModel(selectedChat, settings.localModel);
  const sdEngine = useSdRuntimeStatus();
  const imageCaps = useImageModelCapabilities(activeModelId, settings.apiProvider);
  const audioCaps=useAudioCapabilities(activeModelId,settings.apiProvider);
  const videoCaps=useVideoCapabilities(activeModelId,settings.apiProvider);
  const [videoSettings]=useVideoSettings(activeModelId,videoCaps);
  const [audioSettings]=useAudioSettings(activeModelId,audioCaps);
  const [imageSettings] = useImageGenerationSettings(activeModelId, imageCaps);
  const imageBadge = formatImageSettingsBadge(imageSettings, imageCaps);
  const effectiveBadge = imageCaps.isImageGenerator
    ? (imageBadge ?? (imageCaps.supportsReasoning ? activeThinkingBadge : null))
    : videoCaps.generator?(videoSettings.resolution+" · "+videoSettings.aspect):audioCaps.generator?(audioCaps.duration?`${audioSettings.duration??audioCaps.defaultDuration??0} ${t("sec.")}${(audioSettings.count??1)>1?` · ×${audioSettings.count}`:""}`:audioSettings.outputFormat?.toUpperCase()):activeThinkingBadge;
  const [registryByBase, setRegistryByBase] = useState<Record<string, Record<string, ModelModalities>>>({});

  useEffect(() => {
    if (!modelMenuOpen || modelMenuTab !== "api") return;
    let alive = true;
    const modelsByBase = new Map<string, string[]>();
    const addModel = (rawBase: string | undefined, modelId: string) => {
      const clean = (rawBase ?? "").trim().replace(/\/+$/, "");
      if (!clean || !modelId) return;
      const list = modelsByBase.get(clean) ?? [];
      list.push(modelId);
      modelsByBase.set(clean, list);
    };
    const cfg = settings.apiProvider;
    for (const item of getEnabledApiModels(cfg)) {
      const base =
        cfg?.providers?.[item.preset]?.baseUrl ||
        (item.preset === cfg?.preset ? cfg?.baseUrl : "") ||
        "";
      addModel(base, item.modelId);
    }
    for (const [base, ids] of modelsByBase) {
      void loadRegistryModalities(base, ids).then((rows) => {
        if (alive) setRegistryByBase((prev) => ({ ...prev, [base]: rows }));
      });
    }
    return () => {
      alive = false;
    };
  }, [modelMenuOpen, modelMenuTab, settings.apiProvider]);

  return (
    <div className="model-picker" ref={modelPickerRef}>
      <button
        type="button"
        className={`model-picker-trigger ${modelMenuOpen ? "open" : ""}`}
        data-tooltip={t("Модель и глубина ответа")}
        onClick={() => setModelMenuOpen((value) => !value)}
        aria-expanded={modelMenuOpen}
        aria-haspopup="dialog"
      >
        <span>
          {modelDisplayName(activeModelId)}
        </span>
        {effectiveBadge && (
          <span className="model-effort-badge">{effectiveBadge}</span>
        )}
      </button>
      {modelMenuOpen && (
        <div className="model-menu" role="dialog" aria-label={t("Модель и глубина ответа")}>
          <div className="model-menu-header-row">
            <div className="model-menu-heading">{t("Модель")}</div>
            <div
              className={`tuning-backend-switch compact${modelMenuTab === "api" ? " is-api" : ""}`}
              role="group"
              aria-label={t("Режим модели")}
            >
              <span className="tuning-backend-thumb" aria-hidden="true" />
              <button
                type="button"
                className={modelMenuTab === "local" ? "active" : ""}
                onClick={() => setModelMenuTab("local")}
              >
                {t("Локально")}
              </button>
              <button
                type="button"
                className={modelMenuTab === "api" ? "active" : ""}
                onClick={() => setModelMenuTab("api")}
              >
                API
              </button>
            </div>
          </div>
          {modelMenuTab === "api" ? (
            <>
              {(() => {
                const allApiModels = getEnabledApiModels(settings.apiProvider).filter(item=>{
                  const base=(settings.apiProvider?.providers?.[item.preset]?.baseUrl||(item.preset===settings.apiProvider?.preset?settings.apiProvider?.baseUrl:"")||"").trim().replace(/\/+$/,"");
                  const modalities=resolveApiModelModalities(item.preset,item.modelId,settings.apiProvider,registryByBase[base]);
                  return isVideoApi(item.preset,item.modelId,base,settings.apiProvider)||!!apiAudioKind(item.preset,item.modelId,base)||(!modalities.output.length||modalities.output.some(value=>value!=="audio"));
                });
                if (allApiModels.length === 0) {
                  return (
                    <p className="model-menu-empty">
                      {t("API-ключ или модель ещё не настроены.")}
                    </p>
                  );
                }
                const q = apiModelSearch.trim().toLowerCase();
                const visible = q
                  ? allApiModels.filter(
                      (m) =>
                        m.modelId.toLowerCase().includes(q) ||
                        m.presetLabel.toLowerCase().includes(q),
                    )
                  : allApiModels;
                return (
                  <>
                    <input
                      type="search"
                      className="api-models-search"
                      value={apiModelSearch}
                      placeholder={t("Поиск модели…")}
                      onChange={(event) => setApiModelSearch(event.target.value)}
                    />
                    <div className="model-menu-api-list">
                      {visible.length === 0 ? (
                        <p className="model-menu-empty">{t("Ничего не найдено")}</p>
                      ) : (
                        visible.map((item) => {
                          const apiChosen =
                            (selectedChat?.localModel ?? settings.localModel) === item.apiId;
                          const itemBase = (
                            settings.apiProvider?.providers?.[item.preset]?.baseUrl ||
                            (item.preset === settings.apiProvider?.preset ? settings.apiProvider?.baseUrl : "") ||
                            ""
                          )
                            .trim()
                            .replace(/\/+$/, "");
                          const modalities = resolveApiModelModalities(
                            item.preset,
                            item.modelId,
                            settings.apiProvider,
                            registryByBase[itemBase],
                          );
                          return (
                            <button
                              type="button"
                              key={item.apiId}
                              className={"model-option " + (apiChosen ? "chosen" : "")}
                              onClick={() => onSelectModel(formatApiModelName(item.modelId), item.apiId)}
                            >
                              <span>
                                <strong>{formatApiModelName(item.modelId)}</strong>
                                <span className="model-option-meta-row">
                                  <small>{item.presetLabel} · API{apiAudioKind(item.preset,item.modelId,itemBase)?" · "+t(apiAudioKind(item.preset,item.modelId,itemBase)==="music"?"Музыка":"Звуковые эффекты"):""}</small>
                                  <ModelCapabilityIcons modalities={modalities} size="compact" />
                                </span>
                                {!apiAudioKind(item.preset,item.modelId,itemBase)&&<ApiModelPrice model={item.apiId} config={settings.apiProvider} />}
                              </span>
                              {apiChosen && (
                                <span className="model-check" aria-label={t("Выбрана")}>
                                  ✓
                                </span>
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </>
                );
              })()}
              <button
                type="button"
                className="model-menu-catalog"
                onClick={onOpenApiSettings}
              >
                {t("Настроить API-провайдер")}
              </button>
              {activeModelId.startsWith("api:") && !audioCaps.generator&&!videoCaps.generator && (!imageCaps.isImageGenerator || imageCaps.supportsReasoning) && (
                <ThinkingControls
                  model={activeModelId}
                  connected={true}
                  apiConfig={settings.apiProvider}
                  sharedPreferences={thinkingPrefs}
                  onSharedPreferences={setThinkingPrefs}
                />
              )}
              {activeModelId.startsWith("api:")&&videoCaps.generator&&<VideoGenerationControls key={activeModelId} model={activeModelId} capabilities={videoCaps}/>}
              {activeModelId.startsWith("api:") && imageCaps.isImageGenerator && (
                <ImageGenerationControls model={activeModelId} capabilities={imageCaps} />
              )}
            </>
          ) : (
            <>
              {speedCache.error && (
                <p className="model-menu-empty" role="status">
                  {t("Сохранённые замеры скорости недоступны.")}
                </p>
              )}
              {modelSetup.models.length === 0 && (
                <p className="model-menu-empty">{t("Установленных моделей пока нет.")}</p>
              )}
              {modelSetup.models.map((model) => {
                const activeLocal = selectedChat?.localModel ?? settings.localModel;
                const chosen = activeLocal === model.name;
                const isVideoGen=model.name.startsWith("video-gen:");
                const isAudioGen=model.capabilities?.includes("audio-generation")===true;
                const needsAudioRuntime=isAudioGen&&model.readiness!=="ready";
                const isImageGen = model.capabilities?.includes("image-generation") === true;
                const needsSdEngine = (isImageGen||isVideoGen) && !sdEngine.status.installed;
                const missingCount = model.missingComponents?.filter(component=>component.role!=="vision_projector").length ?? 0;
                const incomplete = missingCount > 0 || model.readiness === "missing_components";
                const unavailable = incomplete || needsSdEngine || needsAudioRuntime;
                const speedConfig = isImageGen || isAudioGen || isVideoGen
                  ? null
                  : speedSettings(
                      speedCache.data?.profiles?.[model.name],
                      speedCache.data?.speech,
                      speedCache.data?.thinking?.[model.name],
                      chosen
                        ? contextLimit
                        : (settings.modelContexts?.[model.name] ??
                            settings.defaultContext ??
                            32000),
                    );
                const speed = speedConfig ? modelSpeed(model, speedCache.data, speedConfig) : null;
                const isDirectLocal =
                  isImageGen || isAudioGen || isVideoGen || model.name.startsWith("gguf:") ||
                  model.name.startsWith("local:") ||
                  model.name.startsWith("local-image:");
                const unavailableTooltip = model.readiness==="missing-audio-model" ? t("Audio model files missing") : needsAudioRuntime ? t("Нужен аудиодвижок. Откройте «Компьютер и контекст» в настройках.") : needsSdEngine
                  ? t("Для запуска нужен диффузионный движок. Установите его в настройках моделей.")
                  : incomplete
                    ? t("Не хватает файлов ({{count}}). Откройте настройки или каталог моделей, чтобы установить их.", {
                        count: missingCount || 1,
                      })
                    : undefined;
                const subLabel = isAudioGen ? t(model.readiness==="missing-audio-model"?"Audio model files missing":needsAudioRuntime?"Нужен аудиодвижок":model.audioKind==="music"?"Музыка · CPU":"Звуки · CPU") : needsSdEngine
                  ? t("Нужен диффузионный движок")
                  : incomplete
                    ? t("Не хватает файлов ({{count}})", { count: missingCount || 1 })
                    : isImageGen
                      ? (model.details?.quantization_level || t("Генерация изображений"))
                      : (model.details?.quantization_level ?? model.name);
                return (
                  <button
                    type="button"
                    key={model.name}
                    disabled={unavailable || (!modelSetup.connected && !isDirectLocal)}
                    className={
                      "model-option" +
                      (chosen ? " chosen" : "") +
                      (unavailable ? " incomplete" : "")
                    }
                    data-tooltip={unavailableTooltip}
                    onClick={() => {
                      if (!unavailable) onSelectModel(modelDisplayName(model.name), model.name);
                    }}
                  >
                    <span>
                      <strong>{modelDisplayName(model.name)}</strong>
                      <span className="model-option-meta-row">
                        <small>
                          {subLabel}
                          {!unavailable && speed && <ModelSpeedValue speed={speed} />}
                          {!unavailable && isImageGen && <ImageSpeedValue sample={measuredImageSpeed(model,speedCache.data)}/>}
                        </small>
                        <ModelCapabilityIcons
                          modalities={resolveLocalModelModalities(model)}
                          size="compact"
                        />
                      </span>
                      {chosen && !unavailable && !isImageGen && !isAudioGen && !isVideoGen && (
                        <HardwareBadge assessment={hardwareAssessment} />
                      )}
                    </span>
                    {chosen && !unavailable && (
                      <span className="model-check" aria-label={t("Выбрана")}>
                        ✓
                      </span>
                    )}
                  </button>
                );
              })}
              <button
                type="button"
                className="model-menu-catalog"
                onClick={onOpenCatalog}
              >
                {t("Открыть каталог моделей")}
              </button>
              {!activeModelId.startsWith("api:") && !audioCaps.generator&&!videoCaps.generator && (!imageCaps.isImageGenerator || imageCaps.supportsReasoning) && (
                <ThinkingControls
                  model={activeModelId}
                  connected={modelSetup.connected || activeModelId.startsWith("gguf:")}
                  sharedPreferences={thinkingPrefs}
                  onSharedPreferences={setThinkingPrefs}
                />
              )}
              {!activeModelId.startsWith("api:") && imageCaps.isImageGenerator && sdEngine.status.installed && (
                <ImageGenerationControls model={activeModelId} capabilities={imageCaps} />
              )}
              {!activeModelId.startsWith("api:")&&videoCaps.generator&&<VideoGenerationControls key={activeModelId} model={activeModelId} capabilities={videoCaps}/>}
              {audioCaps.generator&&<AudioGenerationControls model={activeModelId} capabilities={audioCaps} speedData={speedCache.data}/>}
              {!activeModelId.startsWith("api:") && imageCaps.isImageGenerator && !sdEngine.loading && !sdEngine.status.installed && (
                <p className="model-menu-empty">
                  {t("Для запуска нужен диффузионный движок. Установите его в настройках моделей.")}
                </p>
              )}
            </>
          )}
          {modelMenuTab === "api" && videoCaps.generator && <VideoGenerationControls model={activeModelId} capabilities={videoCaps}/>}
          {modelMenuTab === "api" && audioCaps.generator && <AudioGenerationControls model={activeModelId} capabilities={audioCaps} speedData={speedCache.data}/>}
        </div>
      )}
    </div>
  );
}
