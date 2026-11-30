import { ApiModelPrice } from "../models/ApiModelPrice";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import type { ApiPresetKey, ApiProviderConfig, ApiProviderEntry } from "../../types/workspace";

export const API_PRESETS: Record<ApiPresetKey, { label: string; baseUrl: string }> = {
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  google: { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  xai: { label: "xAI Grok", baseUrl: "https://api.x.ai/v1" },
  custom: { label: "Custom URL", baseUrl: "" },
};

export const DEFAULT_API_PROVIDER: ApiProviderConfig = {
  enabled: false,
  preset: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  apiKey: "",
  model: "",
  models: [],
  providers: {},
};

export function apiPresetLabel(config: ApiProviderConfig | undefined, preset: ApiPresetKey) {
 return config?.providers?.[preset]?.label || API_PRESETS[preset]?.label || "Custom URL";
}
export function apiPresetKeys(config?: ApiProviderConfig): ApiPresetKey[] {
 return [...Object.keys(API_PRESETS),...Object.keys(config?.providers??{}).filter(key=>/^custom-[a-zA-Z0-9-]+$/.test(key))] as ApiPresetKey[];
}
function validPreset(key: ApiPresetKey) { return !!API_PRESETS[key] || /^custom-[a-zA-Z0-9-]+$/.test(key); }
function getEntry(config: ApiProviderConfig, preset: ApiPresetKey): ApiProviderEntry {
  const stored = config.providers?.[preset];
  if (stored) return stored;
  if (config.preset === preset && (config.apiKey || config.model || config.models?.length)) {
    return {
      baseUrl: config.baseUrl || (API_PRESETS[preset]?.baseUrl ?? ""),
      apiKey: config.apiKey,
      model: config.model,
      speechModel: config.speechModel,
      models: config.models ?? [],
      disabledModels: [],
    };
  }
  return {
    baseUrl: (API_PRESETS[preset]?.baseUrl ?? ""),
    apiKey: "",
    model: "",
    speechModel: "",
    models: [],
    disabledModels: [],
  };
}

export const DEFAULT_API_CONTEXT_WINDOW = 128_000;

export function parseApiModelRef(
  model: string,
): { preset?: ApiPresetKey; modelId: string } | null {
  if (!model.startsWith("api:")) return null;
  const rest = model.slice(4);
  const colonIdx = rest.indexOf(":");
  if (colonIdx > 0) {
    const maybePreset = rest.slice(0, colonIdx) as ApiPresetKey;
    if (validPreset(maybePreset)) {
      return { preset: maybePreset, modelId: rest.slice(colonIdx + 1) };
    }
  }
  return { modelId: rest };
}

export function getApiModelContextWindow(
  config: ApiProviderConfig | undefined,
  model: string,
): number | undefined {
  if (!config) return undefined;
  const parsed = parseApiModelRef(model);
  if (!parsed) return undefined;
  const preset = parsed.preset ?? config.preset;
  const entry = getEntry(config, preset);
  const fromEntry = entry.modelContexts?.[parsed.modelId];
  if (typeof fromEntry === "number" && fromEntry > 0) return fromEntry;
  // Legacy root metadata belongs only to the currently configured provider.
  const fromRoot = !config.providers?.[preset] && preset === config.preset && entry.baseUrl.trim() === config.baseUrl?.trim()
    ? config.modelContexts?.[parsed.modelId] : undefined;
  if (typeof fromRoot === "number" && fromRoot > 0) return fromRoot;
  return undefined;
}

export function getEnabledApiModels(
  config?: ApiProviderConfig,
): Array<{ preset: ApiPresetKey; presetLabel: string; modelId: string; apiId: string }> {
  if (!config) return [];
  const results: Array<{ preset: ApiPresetKey; presetLabel: string; modelId: string; apiId: string }> = [];
  const seen = new Set<string>();

  for (const preset of apiPresetKeys(config)) {
    const entry = getEntry(config, preset);
    if (!entry.baseUrl.trim() || (!entry.apiKey.trim() && preset !== "custom" && !preset.startsWith("custom-"))) continue;
    const disabled = new Set(entry.disabledModels ?? []);
    const candidates = [
      ...(entry.model.trim() ? [entry.model.trim()] : []),
      ...(entry.models ?? []),
    ];
    for (const modelId of candidates) {
      if (!modelId || disabled.has(modelId)) continue;
      const apiId = `api:${preset}:${modelId}`;
      if (seen.has(apiId)) continue;
      seen.add(apiId);
      results.push({ preset, presetLabel: apiPresetLabel(config, preset), modelId, apiId });
    }
  }
  return results;
}

export function ApiProviderSettings({
  value,
  onChange,
}: {
  value: ApiProviderConfig;
  onChange: (next: ApiProviderConfig) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const preset: ApiPresetKey = validPreset(value.preset) ? value.preset : "openrouter";
  const entry = getEntry(value, preset);

  function updateEntry(patch: Partial<ApiProviderEntry>, nextPreset: ApiPresetKey = preset) {
    const baseEntry = getEntry(value, nextPreset);
    const updated: ApiProviderEntry = { ...baseEntry, ...patch };
    const nextProviders: Partial<Record<ApiPresetKey, ApiProviderEntry>> = {
      ...(value.providers ?? {}),
      [preset]: entry,
      [nextPreset]: updated,
    };
    onChange({
      ...value,
      preset: nextPreset,
      baseUrl: updated.baseUrl,
      apiKey: updated.apiKey,
      model: updated.model,
      speechModel: updated.speechModel,
      models: updated.models,
      providers: nextProviders,
    });
  }

  function switchPreset(nextPreset: ApiPresetKey) {
    setStatus(null);
    setModelSearch("");
    const currentProviders: Partial<Record<ApiPresetKey, ApiProviderEntry>> = {
      ...(value.providers ?? {}),
      [preset]: entry,
    };
    const target = getEntry({ ...value, providers: currentProviders }, nextPreset);
    onChange({
      ...value,
      preset: nextPreset,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      speechModel: target.speechModel,
      models: target.models,
      providers: { ...currentProviders, [nextPreset]: target },
    });
  }

  async function testAndLoadModels() {
    if (testing) return;
    setTesting(true);
    setStatus(null);
    try {
      const result = await invoke<{
        ok: boolean;
        models: string[];
        modelContexts?: Record<string, number>;
        thinkingModels?: string[];
        message: string;
      }>("api_test_connection", {
        baseUrl: entry.baseUrl,
        apiKey: entry.apiKey,
      });
      updateEntry({
        models: result.models,
        modelContexts: { ...(entry.modelContexts ?? {}), ...(result.modelContexts ?? {}) },
        thinkingModels: result.thinkingModels ?? entry.thinkingModels,
        model: entry.model || result.models[0] || "",
      });
      setStatus({ ok: true, text: result.message });
    } catch (reason) {
      setStatus({ ok: false, text: String(reason) });
    } finally {
      setTesting(false);
    }
  }

  const disabledSet = new Set(entry.disabledModels ?? []);
  const discoveredModels = new Set(entry.models ?? []);
  const enabledCount = [...discoveredModels].filter((id) => !disabledSet.has(id)).length;
  function setAllModelsEnabled(enabled: boolean) {
    const disabledModels = enabled
      ? [...disabledSet].filter((id) => !discoveredModels.has(id))
      : [...new Set([...disabledSet, ...discoveredModels])];
    updateEntry({ disabledModels });
  }
  const filteredModels = (entry.models ?? []).filter(
    (m) => !modelSearch.trim() || m.toLowerCase().includes(modelSearch.trim().toLowerCase()),
  );

  return (
    <section className="tuning-model-card api-provider-card" aria-label={t("Настройка API-провайдера")}>
      <div className="api-provider-header">
        <div>
          <h2>{t("Онлайн-провайдеры (OpenAI-compatible API)")}</h2>
          <p>
            {t(
              "Можно подключить сразу несколько провайдеров — ключи и модели сохраняются отдельно для каждого.",
            )}
          </p>
        </div>
      </div>

      <div className="api-preset-row" role="group" aria-label={t("Провайдер")}>
        {apiPresetKeys(value).map((presetKey) => (
          <button
            key={presetKey}
            type="button"
            className={preset === presetKey ? "active" : ""}
            disabled={testing}
            onClick={() => switchPreset(presetKey)}
          >
            {apiPresetLabel(value, presetKey)}
          </button>
        ))}
      </div>

      <div className="api-custom-actions">
        <button type="button" disabled={testing} onClick={()=>{
          const key:ApiPresetKey=`custom-${crypto.randomUUID()}`;
          updateEntry({label:`Custom URL ${apiPresetKeys(value).filter(key=>key.startsWith("custom")).length+1}`,baseUrl:"",apiKey:"",model:"",models:[],disabledModels:[]},key);
          setStatus(null);setModelSearch("");
        }}>{t("Добавить Custom URL")}</button>
        {preset.startsWith("custom-") && <button type="button" disabled={testing} onClick={()=>{
          const providers={...value.providers};delete providers[preset];
          const target=getEntry({...value,providers},"custom");
          onChange({...value,preset:"custom",baseUrl:target.baseUrl,apiKey:target.apiKey,model:target.model,models:target.models,speechModel:target.speechModel,providers});
          setStatus(null);setModelSearch("");
        }}>{t("Удалить подключение")}</button>}
      </div>
      {preset.startsWith("custom") && <label className="api-field"><span>{t("Название подключения")}</span><input value={entry.label??apiPresetLabel(value,preset)} onChange={event=>updateEntry({label:event.target.value})} /></label>}
      <div className="api-field-grid">
        <label className="api-field">
          <span>{t("Базовый URL")}</span>
          <input
            type="url"
            value={entry.baseUrl}
            onChange={(event) => updateEntry({ baseUrl: event.target.value })}
          />
        </label>

        <label className="api-field">
          <span>{t("Ключ API")}</span>
          <div className="api-key-input-wrap">
            <input
              type={showKey ? "text" : "password"}
              value={entry.apiKey}
              placeholder="sk-..."
              autoComplete="off"
              onChange={(event) => updateEntry({ apiKey: event.target.value })}
            />
            <button type="button" className="api-key-toggle" onClick={() => setShowKey((v) => !v)}>
              {showKey ? t("Скрыть") : t("Показать")}
            </button>
          </div>
        </label>

        <label className="api-field">
          <span>{t("ID модели")}</span>
          <input
            type="text"
            value={entry.model}
            onChange={(event) => updateEntry({ model: event.target.value })}
          />
        </label>
      </div>

      <div className="api-provider-actions">
        <button
          type="button"
          className="tuning-auto-button"
          disabled={testing || !entry.baseUrl.trim()}
          onClick={() => void testAndLoadModels()}
        >
          {testing ? t("Проверяем…") : t("Проверить и загрузить модели")}
        </button>
        {status && (
          <span className={`api-status ${status.ok ? "ok" : "error"}`} role="status">
            {status.text}
          </span>
        )}
      </div>

      {entry.models && entry.models.length > 0 && (
        <div className="api-models-section">
          <div className="api-models-header">
            <span>
              {t("Найденные модели")} ({entry.models.length})
            </span>
            <small>{t("Включённые модели отображаются в выборе модели в чате")}</small>
          </div>
          <div className="api-models-bulk-actions" role="group" aria-label={t("Выбор найденных моделей")}>
            <button type="button" data-tooltip={t("Показать все найденные модели этого провайдера в выборе модели")} disabled={testing || enabledCount === discoveredModels.size} onClick={() => setAllModelsEnabled(true)}>
              {t("Выбрать все")}
            </button>
            <button type="button" data-tooltip={t("Скрыть все найденные модели этого провайдера из выбора модели")} disabled={testing || enabledCount === 0} onClick={() => setAllModelsEnabled(false)}>
              {t("Снять выбор")}
            </button>
          </div>
          <input
            type="search"
            className="api-models-search"
            value={modelSearch}
            placeholder={t("Поиск модели…")}
            onChange={(event) => setModelSearch(event.target.value)}
          />
          <div className="api-models-list">
            {filteredModels.map((modelId) => {
              const active = entry.model === modelId;
              const enabled = !disabledSet.has(modelId);
              return (
                <div
                  key={modelId}
                  className={`api-model-row${active ? " active" : ""}${!enabled ? " muted" : ""}`}
                >
                  <button
                    type="button"
                    className="api-model-pick"
                    onClick={() => updateEntry({ model: modelId })}
                  >
                    <span>{modelId}</span>
                  </button>
                  <ApiModelPrice model={`api:${preset}:${modelId}`} config={value} />
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={enabled ? t("Выключить модель") : t("Включить модель")}
                    className={`toggle api-model-toggle${enabled ? " on" : ""}`}
                    onClick={() => {
                      const nextDisabled = enabled
                        ? [...(entry.disabledModels ?? []), modelId]
                        : (entry.disabledModels ?? []).filter((m) => m !== modelId);
                      updateEntry({ disabledModels: nextDisabled });
                    }}
                  >
                    <span />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export function ApiSpeechSettings({
  value,
  onChange,
}: {
  value: ApiProviderConfig;
  onChange: (next: ApiProviderConfig) => void;
}) {
  const preset: ApiPresetKey = validPreset(value.preset) ? value.preset : "openrouter";
  const entry = getEntry(value, preset);
  const sttModels = (entry.models ?? []).filter((m) =>
    /whisper|transcribe|stt|speech|audio|tts/i.test(m),
  );

  function updateSpeechModel(speechModel: string) {
    const updated: ApiProviderEntry = { ...entry, speechModel };
    onChange({
      ...value,
      speechModel,
      providers: { ...(value.providers ?? {}), [preset]: updated },
    });
  }

  const useApiSpeech = !!value.speechUseApi;

  return (
    <section className="tuning-model-card api-provider-card" aria-label={t("Голосовой ввод по API")}>
      <div className="api-speech-toggle-row">
        <div>
          <h2>{t("Голосовой ввод по API (Speech-to-Text)")}</h2>
          <p>
            {useApiSpeech
              ? t("Используется выбранная API-модель распознавания речи.")
              : t("Сейчас используется локальный Whisper. Включите переключатель, чтобы перейти на API.")}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={useApiSpeech}
          aria-label={t("Использовать API для голосового ввода")}
          className={`toggle${useApiSpeech ? " on" : ""}`}
          onClick={() => onChange({ ...value, speechUseApi: !useApiSpeech })}
        >
          <span />
        </button>
      </div>
      {useApiSpeech && (
        <>
          <div className="api-field-grid">
            <label className="api-field">
              <span>{t("Модель распознавания речи (STT)")}</span>
              <input
                type="text"
                value={entry.speechModel ?? ""}
                onChange={(event) => updateSpeechModel(event.target.value)}
              />
            </label>
          </div>
          {sttModels.length > 0 && (
            <div className="api-models-section">
              <div className="api-models-header">
                <span>
                  {t("Доступные голосовые модели")} ({sttModels.length})
                </span>
              </div>
              <div className="api-models-list">
                {sttModels.map((modelId) => {
                  const active = entry.speechModel === modelId;
                  return (
                    <div key={modelId} className={`api-model-row${active ? " active" : ""}`}>
                      <button
                        type="button"
                        className="api-model-pick"
                        onClick={() => updateSpeechModel(modelId)}
                      >
                        <span>{modelId}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
