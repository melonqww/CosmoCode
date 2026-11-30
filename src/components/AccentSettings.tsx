import { t } from "../i18n";
const colors = ["#ffffff", "#8ab5ee", "#b39af1", "#77cfa4", "#edba70", "#ee92ac"];
export function AccentSettings({
  primary,
  secondary,
  skill,
  onChange,
}: {
  primary?: string;
  secondary?: string;
  skill?: string;
  onChange: (value: {
    accentColor?: string;
    secondaryAccentColor?: string;
    skillAccentColor?: string;
  }) => void;
}) {
  return (
    <section className="accent-setting">
      <div>
        <h2>{t("Акцентные цвета")}</h2>
        <p>{t("Цвета кода, выделения и команд скиллов.")}</p>
      </div>
      <div className="accent-color-grid">
        {[
          { label: t("Файлы и код"), value: primary, key: "accentColor" as const },
          { label: t("Выделенный текст"), value: secondary, key: "secondaryAccentColor" as const },
          { label: t("Скиллы в сообщении"), value: skill, key: "skillAccentColor" as const },
        ].map((item) => (
          <div className="accent-color-control" key={item.key}>
            <label>
              <span>{item.label}</span>
              <span className="accent-custom-color">
                <input
                  type="color"
                  value={item.value ?? (item.key === "skillAccentColor" ? "#8ab5ee" : "#ffffff")}
                  aria-label={t("Выбрать цвет: {{value0}}", { value0: item.label })}
                  onChange={(event) => onChange({ [item.key]: event.target.value })}
                />
                <span>{item.value ?? t("По умолчанию")}</span>
              </span>
            </label>
            <div
              className="accent-presets"
              aria-label={t("Готовые цвета: {{value0}}", { value0: item.label })}
            >
              {colors.map((color) => (
                <button
                  type="button"
                  key={color}
                  className={item.value === color ? "chosen" : ""}
                  style={{ background: color }}
                  aria-label={t("Цвет {{value0}} для {{value1}}", { value0: color, value1: item.label })}
                  aria-pressed={item.value === color}
                  onClick={() => onChange({ [item.key]: color })}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="accent-preview">
        {t("Пример: создал папку")}
        <code>test</code> {t(" внутри")}
        <code>D:\Test</code>. <strong>{t("Изменения сохранены.")}</strong>
        <br />
        <span className="composer-skill-command">/create-skill</span>
      </div>
      <button
        type="button"
        className="accent-reset"
        onClick={() =>
          onChange({ accentColor: undefined, secondaryAccentColor: undefined, skillAccentColor: undefined })
        }
      >
        {t("Сбросить цвета")}
      </button>
    </section>
  );
}
