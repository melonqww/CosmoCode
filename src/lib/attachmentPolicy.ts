import { t } from "../i18n";
import { modelBillions } from "./modelCatalog";
import {isVideoAttachment,MAX_VIDEO_INPUT_BYTES} from "./videoInput";
import { isAudioAttachment } from "./audio/attachments";
export function modelAttachmentLimit(profile: string): number {
  const billions = modelBillions(profile);
  if (billions >= 27) return 12;
  if (billions > 4) return 8;
  return 5;
}
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const textExtensions = new Set(
  "txt md markdown csv tsv json jsonl log py js mjs cjs ts tsx jsx rs css scss less html htm yaml yml toml xml sh bash zsh bat cmd ps1 c cpp cc cxx h hpp java cs go rb php swift kt kts sql ini cfg conf env properties vue svelte r tex rst ipynb svg".split(
    " ",
  ),
);
export function isTextAttachment(name: string, type = "") {
  return (
    type.startsWith("text/") ||
    /^application\/(json|javascript|xml)/.test(type) ||
    textExtensions.has(name.split(".").pop()?.toLowerCase() ?? "") ||
    /^(Dockerfile|Makefile|LICENSE|README|\.gitignore|\.env)$/i.test(name)
  );
}
export function attachmentError(file: Pick<File, "name" | "size" | "type">): string {
  if(isVideoAttachment(file.name,file.type)&&file.size>MAX_VIDEO_INPUT_BYTES)return t("Video attachments are limited to 12 MiB and 60 seconds");
  if (file.size > MAX_ATTACHMENT_BYTES) return t("Файл {{name}} превышает 25 МБ.", { name: file.name });
  if (!/\.(pdf|docx|pptx|xlsx|png|jpe?g|webp)$/i.test(file.name) && !isTextAttachment(file.name, file.type) && !isAudioAttachment(file.name,file.type)&&!isVideoAttachment(file.name,file.type))
    return t(
      "Формат файла {{name}} пока не поддерживается. Добавьте документ, изображение или текстовый файл.",
      { name: file.name },
    );
  return "";
}
export const TEXT_ATTACHMENT_CHARS = 60000;
