import {t} from "../i18n";
const labels: Record<string,string> = {
 IMAGE_REFERENCE_UNSUPPORTED:"Эта локальная модель настроена для генерации из текста, а не для редактирования по изображению.", IMAGE_MODEL_PATH_INVALID:"Папка или файл модели не прошли проверку безопасности. Выберите безопасное расположение модели.", IMAGE_COMPONENT_UNVERIFIED:"Дополнительный файл не прошёл проверку совместимости или расположения.",
 CREDENTIAL_ENDPOINT_CHANGED:"Адрес провайдера изменился. Сохраните ключ заново для этого адреса.",
 CREDENTIAL_ENDPOINT_INVALID:"Некорректный адрес API-провайдера.", CREDENTIAL_PROVIDER_MISSING:"API-провайдер не настроен.", CREDENTIAL_WRITE_ONLY:"Ключ можно изменить только через защищённый ввод.", CREDENTIAL_INVALID:"Некорректное значение API-ключа.",
 RUNTIME_CANCELLED:"Установка отменена", RUNTIME_INTEGRITY_FAILED:"Проверка целостности движка не пройдена.", RUNTIME_DOWNLOAD_SIZE:"Размер загрузки движка не совпадает с проверенным.", RUNTIME_DOWNLOAD_FAILED:"Не удалось загрузить движок изображений. Повторите попытку.",
 UPDATE_INTEGRITY_FAILED:"Проверка целостности обновления не пройдена.", UPDATE_VERIFICATION_REQUIRED:"Повторите проверку обновлений перед установкой.", UPDATE_DIGEST_REQUIRED:"Для обновления не опубликована проверенная контрольная сумма.", UPDATE_MANIFEST_CHANGED:"Обновление изменилось. Повторите проверку обновлений.",
 SD_INSTALL_BUSY:"Установка движка уже выполняется.", SD_CANCELLED:"Установка отменена", IMAGE_CANCELLED:"Генерация остановлена",
 SD_INTEGRITY_FAILED:"Проверка целостности движка не пройдена.", SD_DOWNLOAD_SIZE:"Размер загрузки движка не совпадает с проверенным.",
 SD_UNTRUSTED_RUNTIME:"Движок не прошёл проверку. Переустановите его из приложения.", SD_RUNTIME_REQUIRED:"Установите проверенный движок изображений через настройки CosmoCode.",
 SD_VERIFY_FAILED:"Не удалось проверить возможности движка изображений.", SD_DOWNLOAD_FAILED:"Не удалось загрузить движок изображений. Повторите попытку.",
 IMAGE_RESPONSE_TOO_LARGE:"Ответ сервера изображений превышает допустимый размер.", IMAGE_URL_BLOCKED:"Сервер вернул небезопасную ссылку на изображение.",
 IMAGE_UNSUPPORTED_FORMAT:"Поддерживаются только растровые изображения PNG, JPEG, WebP и GIF.", IMAGE_MODEL_NOT_FOUND:"Файл модели изображений не найден.",
};
export function nativeErrorMessage(reason: unknown): string {
 if(reason && typeof reason === "object" && "code" in reason && typeof reason.code === "string") {
   const code=reason.code;const params="params" in reason&&reason.params&&typeof reason.params==="object"?reason.params:{};
   if(code==="IMAGE_COMPONENTS_REQUIRED")return t("Для генерации не хватает файлов модели: {{files}}. Установите их в настройках моделей.",{files:"files" in params?String(params.files):""});
   if(labels[code]) return t(labels[code]);
   if(code==="IMAGE_OPERATION_FAILED") return t("Не удалось выполнить операцию с изображением: {{detail}}",{detail:"detail" in params?String(params.detail):code});
   return t("Ошибка операции с изображением ({{code}}).",{code});
 }
 const text=reason instanceof Error?reason.message:String(reason);
 return labels[text]?t(labels[text]):text.startsWith("audio_")?t(text):text;
}
