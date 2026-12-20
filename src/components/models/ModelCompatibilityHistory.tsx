import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "../../i18n";
import { AnimatedDisclosure } from "../ui/AnimatedDisclosure";

type Check = {
  identity: string;
  current: boolean;
  operation: "text" | "tools" | "images" | "reasoning";
  status: "observed" | "blocked" | "failed";
  detail: string;
  checkedAt: number;
  context: number;
  samples: number;
};

export function ModelCompatibilityHistory({ model }: { model: string }) {
  const [rows, setRows] = useState<Check[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        const result = await invoke<Check[]>("model_compatibility_history", { model });
        if (active && request === revision) { setRows(result); setError(false); }
      } catch { if (active && request === revision) setError(true); }
      finally { if (active && request === revision) setLoading(false); }
    };
    setRows([]); setLoading(true); setError(false);
    void refresh();
    const subscription = listen("cosmocode-model-compatibility-updated", () => void refresh()).catch(() => () => {});
    return () => { active = false; void subscription.then(stop => stop()).catch(() => {}); };
  }, [model]);
  const operations = { text: t("Текст"), tools: t("Инструменты"), images: t("Чтение изображений"), reasoning: t("Рассуждения") };
  const statuses = { observed: t("Наблюдалось в запросе"), blocked: t("Недоступно в этом шаблоне"), failed: t("Ошибка разбора ответа") };
  return <AnimatedDisclosure title={t("История совместимости")} description={t("Результаты запросов для конкретных весов и движка")}>
    <p>{t("Успешный ответ не подтверждает правильность его содержания. После обновления весов или движка нужны новые проверки.")}</p>
    {loading ? <p role="status">{t("Загрузка...")}</p> : error ? <p role="alert">{t("Не удалось прочитать историю совместимости.")}</p> : rows.length === 0 ? <p>{t("Для этой модели ещё нет записей. Они появятся после реальных запросов.")}</p> : <ul>
      {rows.map(row => <li key={row.identity + row.operation} title={row.identity}>
        <strong>{operations[row.operation]}</strong>{" — "}{statuses[row.status]}{" · "}
        {row.current ? t("Текущие веса и движок") : t("Предыдущие веса или движок")}{" · "}
        <time dateTime={new Date(row.checkedAt * 1000).toISOString()}>{new Date(row.checkedAt * 1000).toLocaleString()}</time>
        {" · "}{t("Контекст: {{tokens}}, запросов: {{count}}", { tokens: row.context, count: row.samples })}
      </li>)}
    </ul>}
  </AnimatedDisclosure>;
}
