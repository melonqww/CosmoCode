import type { TFunction } from "i18next";

export function translateGithubText(raw: string, t: TFunction): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  const skipped = text.match(/^File or size limit reached\. Skipped (\d+) files\.$/);
  if (skipped) return t("Превышен лимит размера или количества файлов. Пропущено файлов: {{n}}", {n: skipped[1]});
  if (text.startsWith("Missing section: ")) return t("Раздел больше не найден. Сохранена прежняя версия.") + " " + text.slice(17);
  if (text === "Unspecified") return t("Не указана");

  let m: RegExpMatchArray | null;
  if ((m = text.match(/^Не удалось подключиться к GitHub: ([\s\S]+)$/))) {
    return t("Не удалось подключиться к GitHub: {{detail}}", { detail: m[1] });
  }
  if ((m = text.match(/^Не удалось получить коммит ветки: ([\s\S]+)$/))) {
    return t("Не удалось получить коммит ветки: {{detail}}", { detail: m[1] });
  }
  if ((m = text.match(/^Ветка «(.+)» не найдена \(HTTP (\d+)\)$/))) {
    return t("Ветка «{{branch}}» не найдена (HTTP {{code}})", { branch: m[1], code: m[2] });
  }
  if ((m = text.match(/^Не удалось получить список файлов репозитория: ([\s\S]+)$/))) {
    return t("Не удалось получить список файлов репозитория: {{detail}}", { detail: m[1] });
  }
  if ((m = text.match(/^Не удалось прочитать дерево репозитория \(HTTP (\d+)\)$/))) {
    return t("Не удалось прочитать дерево репозитория (HTTP {{code}})", { code: m[1] });
  }
  if ((m = text.match(/^Не удалось загрузить SKILL\.md: ([\s\S]+)$/))) {
    return t("Не удалось загрузить SKILL.md: {{detail}}", { detail: m[1] });
  }
  if ((m = text.match(/^GitHub вернул HTTP (\d+) при загрузке (.+)$/)) || (m = text.match(/^GitHub HTTP (\d+) \((.+)\)$/))) {
    return t("GitHub вернул HTTP {{code}} при загрузке {{file}}", { code: m[1], file: m[2] });
  }
  if ((m = text.match(/^GitHub вернул HTTP (\d+)$/)) || (m = text.match(/^GitHub HTTP (\d+)$/))) {
    return t("GitHub вернул HTTP {{code}}", { code: m[1] });
  }
  if ((m = text.match(/^Resource size changed: (.+)$/))) {
    return t("Размер файла {{file}} изменился при загрузке", { file: m[1] });
  }
  if ((m = text.match(/^Пропущено файлов неподдерживаемого\/исполняемого формата: (\d+)$/))) {
    return t("Пропущено файлов неподдерживаемого/исполняемого формата: {{count}}", { count: m[1] });
  }
  if ((m = text.match(/^Недопустимый файл скилла: (.+)$/))) {
    return t("Недопустимый файл скилла: {{file}}", { file: m[1] });
  }
  if ((m = text.match(/^Не удалось скачать ([^:]+): ([\s\S]+)$/))) {
    return t("Не удалось скачать {{file}}: {{detail}}", { file: m[1], detail: m[2] });
  }
  if ((m = text.match(/^Файл (.+) должен быть текстом UTF-8$/))) {
    return t("Файл {{file}} должен быть текстом UTF-8", { file: m[1] });
  }
  if ((m = text.match(/^Импортирован (?:из|с) GitHub \((.+)\)$/))) {
    return t("Импортирован с GitHub ({{repo}})", { repo: m[1] });
  }

  return t(text);
}
