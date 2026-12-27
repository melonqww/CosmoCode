import {apiAudioKind} from "../../lib/audio/apiCapabilities";
import {flushPreferences} from "../../lib/workspaceStorage";
import {nativeErrorMessage} from "../../lib/nativeError";
import { ApiModelPrice } from "../models/ApiModelPrice";
import { ModelCapabilityIcons } from "../models/ModelCapabilityIcons";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import {
  resolveApiModelModalities,
  useProviderRegistryModalities,
} from "../../lib/modelModalities";
import type {
  ApiModelOverride,
  ApiPresetKey,
  ApiProviderConfig,
  ApiProviderEntry,
  ModelModalities,
  ModelModality,
} from "../../types/workspace";

import { API_PRESETS, DEFAULT_API_PROVIDER, apiPresetLabel, apiPresetKeys, DEFAULT_API_CONTEXT_WINDOW, parseApiModelRef, getApiModelContextWindow, getEnabledApiModels, getEntry, validPreset } from "../../lib/apiPresets";
export { API_PRESETS, DEFAULT_API_PROVIDER, apiPresetLabel, apiPresetKeys, DEFAULT_API_CONTEXT_WINDOW, parseApiModelRef, getApiModelContextWindow, getEnabledApiModels };

export function ApiProviderSettings({
  value,
  onChange,
}: {
  value: ApiProviderConfig;
  onChange: (next: ApiProviderConfig) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [keyDrafts, setKeyDrafts] = useState<Record<string,string>>({});
  const [testing, setTesting] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const busy = testing || savingKey;
  const [modelSearch, setModelSearch] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const preset: ApiPresetKey = validPreset(value.preset) ? value.preset : "openrouter";
  const entry = getEntry(value, preset);
  const providerModelIds = [
    ...(entry.model.trim() ? [entry.model.trim()] : []),
    ...(entry.models ?? []),
  ];
  const registryModalities = useProviderRegistryModalities(entry.baseUrl, providerModelIds);
  const isCustomPreset = preset === "custom" || preset.startsWith("custom-");
  const selectedModelId = entry.model.trim();
  const selectedAudio=apiAudioKind(preset,selectedModelId,entry.baseUrl);
  const selectedOverride: ApiModelOverride = (selectedModelId && entry.modelOverrides?.[selectedModelId]) || {};
  const selectedResolvedModalities = selectedModelId
    ? resolveApiModelModalities(preset, selectedModelId, value, registryModalities)
    : { input: ["text"] as ModelModality[], output: ["text"] as ModelModality[] };

  function updateModelOverride(patch: Partial<ApiModelOverride>) {
    if (!selectedModelId) return;
    const nextOverride: ApiModelOverride = { ...selectedOverride, ...patch };
    updateEntry({
      modelOverrides: {
        ...(entry.modelOverrides ?? {}),
        [selectedModelId]: nextOverride,
      },
    });
  }

  function toggleOverrideModality(direction: "input" | "output", mod: ModelModality) {
    if (!selectedModelId) return;
    const current =
      direction === "input"
        ? selectedOverride.inputModalities ?? selectedResolvedModalities.input
        : selectedOverride.outputModalities ?? selectedResolvedModalities.output;
    const has = current.includes(mod);
    const next = has ? current.filter((m) => m !== mod) : [...current, mod];
    const ensured: ModelModality[] = next.length > 0 ? next : ["text"];
    if (direction === "input") {
      updateModelOverride({ inputModalities: ensured });
    } else {
      updateModelOverride({ outputModalities: ensured });
    }
  }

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
      hasCredential: updated.hasCredential,
      credentialRevision: updated.credentialRevision,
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
      hasCredential: target.hasCredential,
      credentialRevision: target.credentialRevision,
      model: target.model,
      speechModel: target.speechModel,
      models: target.models,
      providers: { ...currentProviders, [nextPreset]: target },
    });
  }

  async function saveCredential(key: string) {
    setSavingKey(true);
    try {
    // Materialize the provider before the native write; metadata autosaves cannot erase keys.
    const nextEntry = {...entry};
    await import("../../lib/workspaceStorage").then(({writePreference, readPreference}) => {
      const settings = readPreference<Record<string,unknown>>("photon-workspace-settings-v1", {});
      return writePreference("photon-workspace-settings-v1", {...settings,apiProvider:{...value,providers:{...value.providers,[preset]:nextEntry}}});
    });
    await flushPreferences();
    const metadata = await invoke<{hasCredential:boolean;credentialRevision:string}>("api_set_credential", {providerId:preset,baseUrl:entry.baseUrl,key});
    setKeyDrafts(current=>{const next={...current};delete next[preset];return next;});
    updateEntry(metadata);
    return metadata;
    } finally {setSavingKey(false);}
  }

  async function testAndLoadModels() {
    if (testing) return;
    setTesting(true);
    setStatus(null);
    try {
      await flushPreferences();
      const credential = keyDrafts[preset] ? await saveCredential(keyDrafts[preset]) : {};
      const result = await invoke<{
        ok: boolean;
        models: string[];
        modelContexts?: Record<string, number>;
        modelModalities?: Record<string, ModelModalities>;
        thinkingModels?: string[];
        message: string;
      }>("api_test_connection", {
        baseUrl: entry.baseUrl,
        providerId: preset,
      });
      updateEntry({
        ...credential,
        models: result.models,
        modelContexts: { ...(entry.modelContexts ?? {}), ...(result.modelContexts ?? {}) },
        modelModalities: { ...(entry.modelModalities ?? {}), ...(result.modelModalities ?? {}) },
        thinkingModels: result.thinkingModels ?? entry.thinkingModels,
        model: entry.model || result.models[0] || "",
      });
      setStatus({ ok: true, text: result.message });
    } catch (reason) {
      setStatus({ ok: false, text: nativeErrorMessage(reason) });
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
          <h2>{t("API providers")}</h2>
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
            disabled={busy}
            onClick={() => switchPreset(presetKey)}
          >
            {apiPresetLabel(value, presetKey)}
          </button>
        ))}
      </div>

      <div className="api-custom-actions">
        <button type="button" disabled={busy} onClick={()=>{
          const key:ApiPresetKey=`custom-${crypto.randomUUID()}`;
          updateEntry({label:`Custom URL ${apiPresetKeys(value).filter(key=>key.startsWith("custom")).length+1}`,baseUrl:"",hasCredential:false,model:"",models:[],disabledModels:[]},key);
          setStatus(null);setModelSearch("");
        }}>{t("Добавить Custom URL")}</button>
        {preset.startsWith("custom-") && <button type="button" disabled={busy} onClick={()=>{
          const providers={...value.providers};delete providers[preset];
          const target=getEntry({...value,providers},"custom");
          onChange({...value,preset:"custom",baseUrl:target.baseUrl,hasCredential:target.hasCredential,credentialRevision:target.credentialRevision,model:target.model,models:target.models,speechModel:target.speechModel,providers});
          setStatus(null);setModelSearch("");
        }}>{t("Удалить подключение")}</button>}
      </div>
      {preset.startsWith("custom") && <label className="api-field"><span>{t("Название подключения")}</span><input value={entry.label??apiPresetLabel(value,preset)} onChange={event=>updateEntry({label:event.target.value})} /></label>}
      <div className="api-field-grid">
        <label className="api-field">
          <span>{t("Базовый URL")}</span>
          <input
            type="url"
            disabled={busy}
            value={entry.baseUrl}
            onChange={(event) => updateEntry({ baseUrl: event.target.value })}
          />
        </label>

        <label className="api-field">
          <span>{t("Ключ API")}</span>
          <div className="api-key-input-wrap">
            <input
              type={showKey ? "text" : "password"}
              disabled={busy}
              value={keyDrafts[preset] ?? ""}
              placeholder={entry.hasCredential ? t("Ключ сохранён. Введите новый, чтобы заменить.") : "sk-..."}
              autoComplete="off"
              onChange={(event) => setKeyDrafts(current=>({...current,[preset]:event.target.value}))}
            />
            <button type="button" className="api-key-toggle" onClick={() => setShowKey((v) => !v)}>
              {showKey ? t("Скрыть") : t("Показать")}
            </button>
          </div>
          <button type="button" disabled={busy || !keyDrafts[preset] || !entry.baseUrl.trim()} onClick={()=>void saveCredential(keyDrafts[preset]).catch(reason=>setStatus({ok:false,text:nativeErrorMessage(reason)}))}>{t("Сохранить ключ")}</button>
          {entry.hasCredential && <button type="button" disabled={busy} onClick={()=>void saveCredential("").catch(reason=>setStatus({ok:false,text:nativeErrorMessage(reason)}))}>{t("Удалить ключ")}</button>}
        </label>

        <label className="api-field">
          <span>{t("ID модели")}</span>
          <input
            type="text"
            disabled={busy}
            value={entry.model}
            onChange={(event) => updateEntry({ model: event.target.value })}
          />
        </label>
      </div>

      {(preset==="elevenlabs"||preset==="google")&&<p>{t("Music and sound model availability depends on your provider account. Generation may incur charges; connection checks do not generate audio.")}</p>}
      <div className="api-provider-actions">
        <button
          type="button"
          className="tuning-auto-button"
          disabled={busy || !entry.baseUrl.trim()}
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

      {!selectedAudio && (isCustomPreset || selectedModelId) && (
        <details className="api-override-panel">
          <summary>
            {selectedModelId
              ? t("Параметры и возможности модели: {{model}}", { model: selectedModelId })
              : t("Параметры совместимости сервера")}
          </summary>
          <div className="api-override-body">
            {selectedModelId && (
              <>
                <div className="api-override-limits">
                  <label className="api-field">
                    <span>{t("Контекст (токенов, необязательно)")}</span>
                    <input
                      type="number"
                      min={1024}
                      max={10000000}
                      step={1024}
                      placeholder={String(entry.modelContexts?.[selectedModelId] ?? 128000)}
                      value={selectedOverride.contextWindow ?? ""}
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        const num = raw ? Number(raw) : undefined;
                        updateModelOverride({
                          contextWindow: num && Number.isFinite(num) && num > 0 ? Math.round(num) : undefined,
                        });
                      }}
                    />
                  </label>
                  <label className="api-field">
                    <span>{t("Макс. токенов ответа (необязательно)")}</span>
                    <input
                      type="number"
                      min={256}
                      max={1000000}
                      step={256}
                      placeholder={t("По умолчанию провайдера")}
                      value={selectedOverride.maxOutputTokens ?? ""}
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        const num = raw ? Number(raw) : undefined;
                        updateModelOverride({
                          maxOutputTokens: num && Number.isFinite(num) && num > 0 ? Math.round(num) : undefined,
                        });
                      }}
                    />
                  </label>
                </div>
                <div className="api-override-modalities">
                  <div className="api-override-group">
                    <span className="api-override-label">{t("Анализ (вход)")}</span>
                    <div className="api-override-chips">
                      {(
                        [
                          ["text", t("Текст")],
                          ["image", t("Изображения")],
                          ["audio", t("Аудио")],
                          ["video", t("Видео")],
                        ] as const
                      ).map(([mod, label]) => {
                        const activeMod = selectedResolvedModalities.input.includes(mod);
                        return (
                          <button
                            key={`in-${mod}`}
                            type="button"
                            className={`api-override-chip${activeMod ? " active" : ""}`}
                            aria-pressed={activeMod}
                            onClick={() => toggleOverrideModality("input", mod)}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="api-override-group">
                    <span className="api-override-label">{t("Создание (генерация)")}</span>
                    <div className="api-override-chips">
                      {(
                        [
                          ["text", t("Текст")],
                          ["image", t("Изображения")],
                          ["audio", t("Аудио")],
                          ["video", t("Видео")],
                        ] as const
                      ).map(([mod, label]) => {
                        const activeMod = selectedResolvedModalities.output.includes(mod);
                        return (
                          <button
                            key={`out-${mod}`}
                            type="button"
                            className={`api-override-chip${activeMod ? " active" : ""}`}
                            aria-pressed={activeMod}
                            onClick={() => toggleOverrideModality("output", mod)}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div className="api-override-checks">
                  <label className="api-override-check">
                    <input
                      type="checkbox"
                      checked={selectedOverride.supportsTools !== false}
                      onChange={(event) => updateModelOverride({ supportsTools: event.target.checked })}
                    />
                    <span>{t("Поддержка инструментов (tool calling)")}</span>
                  </label>
                  <label className="api-override-check">
                    <input
                      type="checkbox"
                      checked={selectedOverride.supportsThinking !== false}
                      onChange={(event) => updateModelOverride({ supportsThinking: event.target.checked })}
                    />
                    <span>{t("Передавать параметры рассуждений")}</span>
                  </label>
                </div>
              </>
            )}
            {isCustomPreset && (
              <label className="api-override-check">
                <input
                  type="checkbox"
                  checked={!!entry.disableStreamOptions}
                  onChange={(event) => updateEntry({ disableStreamOptions: event.target.checked })}
                />
                <span>{t("Не отправлять stream_options (для старых OpenAI-совместимых серверов)")}</span>
              </label>
            )}
            {selectedModelId && entry.modelOverrides?.[selectedModelId] && (
              <button
                type="button"
                className="api-override-reset"
                onClick={() => {
                  const next = { ...(entry.modelOverrides ?? {}) };
                  delete next[selectedModelId];
                  updateEntry({ modelOverrides: next });
                }}
              >
                {t("Сбросить параметры модели")}
              </button>
            )}
          </div>
        </details>
      )}

      {entry.models && entry.models.length > 0 && (
        <div className="api-models-section">
          <div className="api-models-header">
            <span>
              {t("Найденные модели")} ({entry.models.length})
            </span>
            <small>{t("Включённые модели отображаются в выборе модели в чате")}</small>
          </div>
          <div className="api-models-bulk-actions" role="group" aria-label={t("Выбор найденных моделей")}>
            <button type="button" data-tooltip={t("Показать все найденные модели этого провайдера в выборе модели")} disabled={busy || enabledCount === discoveredModels.size} onClick={() => setAllModelsEnabled(true)}>
              {t("Выбрать все")}
            </button>
            <button type="button" data-tooltip={t("Скрыть все найденные модели этого провайдера из выбора модели")} disabled={busy || enabledCount === 0} onClick={() => setAllModelsEnabled(false)}>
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
              const modalities = resolveApiModelModalities(preset, modelId, value, registryModalities);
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
                  <ModelCapabilityIcons modalities={modalities} size="row" />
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
