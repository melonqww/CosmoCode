import { t } from "../../i18n";
import {
  buildCompactionModelOptions,
  COMPACTION_SETTINGS_KEY,
  DEFAULT_COMPACTION_SETTINGS,
  normalizeCompactionSettings,
  type CompactionModelSettings,
} from "../../lib/compactionSettings";
import type { LocalModel } from "../../lib/localInference";
import { useWorkspaceValue } from "../../lib/workspaceStorage";
import type { ApiProviderConfig } from "../../types/workspace";
import { AnimatedDisclosure } from "../ui/AnimatedDisclosure";
import { CatalogSelect } from "../ui/CatalogSelect";

function ensureSelectedOption(
  options: { value: string; label: string }[],
  selected: string,
): { value: string; label: string }[] {
  if (!selected || options.some((item) => item.value === selected)) return options;
  return [...options, { value: selected, label: selected }];
}

export function CompactionModelSection({
  localModels,
  apiConfig,
}: {
  localModels: LocalModel[];
  apiConfig?: ApiProviderConfig;
}) {
  const [settings, setSettings] = useWorkspaceValue<CompactionModelSettings>(
    COMPACTION_SETTINGS_KEY,
    DEFAULT_COMPACTION_SETTINGS,
    normalizeCompactionSettings,
  );
  const baseOptions = buildCompactionModelOptions(
    localModels,
    apiConfig,
    t("Текущая модель чата (по умолчанию)"),
  );

  return (
    <AnimatedDisclosure
      title={t("Сжатие контекста")}
      description={t("Модель для сжатия истории: общая или отдельно для API и локальных чатов")}
    >
      <div className="compaction-settings">
        <label className="compaction-switch-row">
          <div>
            <strong>{t("Общая модель для всех чатов")}</strong>
            <p>
              {t(
                "Если включено — одна модель сжимает и локальные, и API-чаты. Если выключено — можно настроить отдельно.",
              )}
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.useSharedModel}
            onChange={(event) =>
              setSettings((current) => ({ ...current, useSharedModel: event.target.checked }))
            }
          />
        </label>

        {settings.useSharedModel ? (
          <section className="compaction-model-row">
            <div>
              <h2>{t("Общая модель сжатия")}</h2>
              <p>
                {t(
                  "Используется для сжатия истории любых чатов. Оставьте «Текущая модель чата», чтобы сжимать той же моделью.",
                )}
              </p>
            </div>
            <CatalogSelect
              label={t("Общая модель сжатия")}
              value={settings.sharedModel}
              onChange={(value) => setSettings((current) => ({ ...current, sharedModel: value }))}
              options={ensureSelectedOption(baseOptions, settings.sharedModel)}
            />
          </section>
        ) : (
          <>
            <section className="compaction-model-row">
              <div>
                <h2>{t("Для API-чатов")}</h2>
                <p>
                  {t(
                    "Модель, которая сжимает контекст в чатах с API-моделями. Можно выбрать локальную модель, чтобы не тратить токены API.",
                  )}
                </p>
              </div>
              <CatalogSelect
                label={t("Модель сжатия для API-чатов")}
                value={settings.apiModel}
                onChange={(value) => setSettings((current) => ({ ...current, apiModel: value }))}
                options={ensureSelectedOption(baseOptions, settings.apiModel)}
              />
            </section>
            <section className="compaction-model-row">
              <div>
                <h2>{t("Для локальных чатов")}</h2>
                <p>
                  {t(
                    "Модель, которая сжимает контекст в чатах с локальными моделями. Можно выбрать более быструю модель.",
                  )}
                </p>
              </div>
              <CatalogSelect
                label={t("Модель сжатия для локальных чатов")}
                value={settings.localModel}
                onChange={(value) => setSettings((current) => ({ ...current, localModel: value }))}
                options={ensureSelectedOption(baseOptions, settings.localModel)}
              />
            </section>
          </>
        )}
      </div>
    </AnimatedDisclosure>
  );
}
