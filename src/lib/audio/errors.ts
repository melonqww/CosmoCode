import {t} from "../../i18n";
export function readableAudioError(reason:unknown):Error{
 const value=String(reason instanceof Error?reason.message:reason);
 if(/audio_model_disabled/.test(value))return new Error(t("Selected API model is disabled."));
 const http=/^Audio provider HTTP (\d{3})/.exec(value);
 if(http)return new Error(t("Audio provider returned HTTP {{status}}",{status:http[1]}));
 const code=/^(?:Error: )?((?:audio|speech)_[a-z_]+)(?::|$)/.exec(value)?.[1];
 if(code){const translated=t(code);if(translated!==code)return new Error(translated);}
 if(/audio_cancelled|speech_cancelled/.test(value))return new Error(t("Генерация остановлена"));
 if(/audio_model_repair_required/.test(value))return new Error(t("Audio model files missing"));
 if(/audio_runtime_missing/.test(value))return new Error(t("Нужен аудиодвижок. Откройте «Компьютер и контекст» в настройках."));
 if(/audio_disk_space/.test(value))return new Error(t("Недостаточно свободного места для аудиомодели."));
 if(/audio_converter_missing/.test(value))return new Error(t("Для других форматов установите FFmpeg."));
 if(/audio_large_download_required/.test(value))return new Error(t("Confirm the exact size before downloading this large model."));
 if(/audio_license_required/.test(value))return new Error(t("Подтвердите согласие с лицензией модели."));
 if(/audio_metadata_changed/.test(value))return new Error(t("Файлы модели изменились. Проверьте размер и подтвердите скачивание снова."));
 if(/audio_download_limit/.test(value))return new Error(t("Размер модели превышает допустимый предел загрузки."));
 if(/speech_model_missing|speech_runtime/.test(value))return new Error(t("Для аудиофайла установите модель распознавания речи в настройках моделей."));
 if(/^audio_[a-z_]+/.test(value))return new Error(t("Не удалось обработать аудио. Проверьте модель, её дополнительные файлы и выбранный формат."));
 return reason instanceof Error?reason:new Error(value);
}
