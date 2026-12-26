import { t } from "../i18n";
import {readableAudioError} from "./audio/errors";
export class LocalInferenceError extends Error {
  constructor(
    message: string,
    public details: string,
  ) {
    super(message);
    this.name = "LocalInferenceError";
  }
  toString() {
    return this.message;
  }
}
export function readableInferenceError(reason: unknown, model: string, tools: unknown[]): unknown {
  const raw = String(reason);
  if(/^(?:Error: )?(?:audio|speech)_[a-z_]+/.test(raw))return readableAudioError(reason);
  if (raw.includes("moe_cache_memory")) {
    return new LocalInferenceError(t("Недостаточно физической RAM/VRAM для безопасного кеша MoE. Уменьшите контекст, освободите память или выберите меньшую модель."), raw);
  }
  if (raw.includes("local_template_tools_unsupported")) {
    return new LocalInferenceError(t("Шаблон выбранной модели не поддерживает инструменты. Для этой задачи выберите модель с поддержкой инструментов. Обычный чат остаётся доступен."), raw);
  }
  if (/system message must be (?:at the beginning|the first)|system role.*(?:beginning|first)/i.test(raw)) {
    return new LocalInferenceError(t("Шаблон модели отклонил расположение системных инструкций. Повторите запрос после обновления приложения."), raw);
  }
  if (/out of memory|cudamalloc|failed to allocate|not enough memory|outofdevicememory|unable to allocate|ggml_backend_.*alloc/i.test(raw)) {
    return new LocalInferenceError(
      t("Не хватило оперативной памяти или видеопамяти для запуска модели. Уменьшите контекст, выберите модель полегче или освободите память."),
      raw,
    );
  }
  if (!/peg-native|does not match the expected|failed to parse.*tool|error parsing tool call/i.test(raw))
    return reason;
  const message = t(
    "Движок не смог разобрать ответ модели. Возможна несовместимость шаблона чата, размышления или вызова инструментов. Запрос остановлен; уже выполненные действия не повторялись.",
  );
  const names = tools
    .map((tool) => (tool as { function?: { name?: string } })?.function?.name)
    .filter(Boolean);
  return new LocalInferenceError(message, JSON.stringify({ model, tools: names, error: raw }, null, 2));
}
