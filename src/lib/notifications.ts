import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";

let permissionRequest: Promise<boolean> | null = null;
export async function enableChatNotifications(): Promise<boolean> {
  if (await isPermissionGranted()) return invoke<boolean>("completion_notifications_enabled");
  permissionRequest ??= requestPermission()
    .then(
      async (result) => result === "granted" && (await invoke<boolean>("completion_notifications_enabled")),
    )
    .finally(() => {
      permissionRequest = null;
    });
  return permissionRequest;
}

function preview(text: string): string {
  const plain = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/[*_`#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(plain);
  return characters.length > 180 ? characters.slice(0, 177).join("") + "…" : plain;
}

export async function notifyChatFinished(title: string, answer: string, failed = false, target?: string, shouldNotify?: () => boolean | Promise<boolean>): Promise<void> {
  if (!(await isPermissionGranted()))
    throw new Error(t("Уведомления запрещены. Разрешите их в настройках системы."));
  const name = Array.from(title.replace(/\s+/g, " ").trim() || t("Чат"))
    .slice(0, 80)
    .join("");
  // Permission lookup yields; the user may have returned to this chat meanwhile.
  if (shouldNotify && !(await shouldNotify())) return;
  await invoke("show_completion_notification", {
    target,
    title: `CosmoCode · ${name}`,
    body: t("{{value0}}\n{{value1}}", {
      value0: failed ? t("Работа завершилась с ошибкой.") : t("Ответ готов."),
      value1: preview(answer) || t("Ответ готов."),
    }),
  });
}
