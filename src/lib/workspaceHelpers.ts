import {xlsxOverview} from '../../tools/xlsx-contract.mjs';
import { invoke } from "@tauri-apps/api/core";
import { pdfOverview } from '../../tools/pdf-contract.mjs';
import { docxOverview } from '../../tools/docx-contract.mjs';
import { t } from "../i18n";
import { isRunActive, maintainArchive, recoverRun } from "./chatLifecycle";
import { pauseExecutionPlans } from "./executionPlans";
import {isVideoAttachment,validateVideoAttachment} from "./videoInput";
import { attachmentError, isTextAttachment, TEXT_ATTACHMENT_CHARS } from "./attachmentPolicy";
import type { Attachment, Chat, Project, ProjectChatFolder } from "../types/workspace";

export function titleFrom(text: string) {
  const title = text.replace(/\s+/g, " ").trim();
  return title.length > 34 ? `${title.slice(0, 34)}…` : title || t("Новый чат");
}

export function hydrateChats(chats: Chat[]): Chat[] {
  return maintainArchive(chats).map((chat) => ({
    ...chat,
    executionPlans: pauseExecutionPlans(chat.executionPlans ?? []),
    ...(chat.subagent && (chat.subagent.status === "running" || chat.subagent.status === "queued")
      ? {
          subagent: {
            ...chat.subagent,
            status: "stopped" as const,
            finishedAt: chat.subagent.finishedAt ?? Date.now(),
          },
        }
      : {}),
    messages: chat.messages.map((message) =>
      message.run && isRunActive(message.run) ? { ...message, run: recoverRun(message.run) } : message,
    ),
  }));
}

export function treeFileLabel(name: string) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (["md", "mdx"].includes(extension)) return "M";
  if (["ts", "tsx", "js", "jsx", "rs", "py", "css", "html", "json"].includes(extension)) return "{}";
  return extension.slice(0, 2).toUpperCase() || "·";
}

export async function fileToAttachment(file: File, parseDocument = false): Promise<Attachment> {
  const office = /\.(pdf|docx|pptx|xlsx|csv|tsv)$/i.test(file.name);
  const invalid = attachmentError(file);
  if (invalid) throw new Error(invalid);
  const attachment = await new Promise<Attachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        name: file.name,
        type:
          (file.type !== "application/octet-stream" && file.type) ||
          (
            {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              webp: "image/webp",
              wav: "audio/wav",
              mp3: "audio/mpeg",
              m4a: "audio/mp4",
              ogg: "audio/ogg",
              opus: "audio/opus",
              flac: "audio/flac",
              webm: "video/webm",
              mp4: "video/mp4",
              aac: "audio/aac",
            } as Record<string, string>
          )[file.name.split(".").pop()?.toLowerCase() ?? ""] ||
          "application/octet-stream",
        size: file.size,
        dataUrl: String(reader.result),
      });
    reader.onerror = () => reject(new Error(t("Не удалось прочитать вложение {{name}}", { name: file.name }) + ": " + (reader.error?.message ?? "FileReader failed")));
    reader.readAsDataURL(file);
  });
  if(isVideoAttachment(attachment.name,attachment.type)){
    if(/^data:application\/octet-stream;base64,/.test(attachment.dataUrl))attachment.dataUrl=attachment.dataUrl.replace(/^data:application\/octet-stream;/,"data:"+attachment.type+";");
    const meta=await validateVideoAttachment(attachment.dataUrl);attachment.type=meta.mimeType;attachment.videoDuration=meta.duration;
  }
  if(attachment.type.startsWith("audio/")&&/^data:application\/octet-stream;base64,/.test(attachment.dataUrl))attachment.dataUrl=attachment.dataUrl.replace(/^data:application\/octet-stream;/,"data:"+attachment.type+";");
  if (parseDocument && office) {
    const result = await invoke<{
      text: string;
      format: string;
      totalUnits: number;
      readUnits: number;
      truncated: boolean;
      warnings: string[];
      pdfSource?: Attachment['pdfSource'];
      docxSource?: Attachment['docxSource'];
      xlsxSource?: Attachment['xlsxSource'];
    }>("extract_document_attachment", { name: file.name, dataUrl: attachment.dataUrl }).catch((reason: unknown) => {
      throw new Error(t("Не удалось прочитать вложение {{name}}", { name: file.name }) + ": " + String(reason));
    });
    attachment.xlsxSource = result.xlsxSource ? {...result.xlsxSource,name:file.name}:undefined;
    attachment.pdfSource = result.pdfSource ? { ...result.pdfSource, name: file.name } : undefined;
    attachment.docxSource = result.docxSource ? { ...result.docxSource, name: file.name } : undefined;
    attachment.extractedText = attachment.xlsxSource ? JSON.stringify(xlsxOverview(attachment.xlsxSource)) : attachment.pdfSource ? JSON.stringify(pdfOverview(attachment.pdfSource)) : attachment.docxSource ? JSON.stringify(docxOverview(attachment.docxSource)) : result.text;
    attachment.documentInfo = {
      format: result.format,
      totalUnits: result.totalUnits,
      readUnits: result.readUnits,
      truncated: result.truncated,
      warnings: result.warnings,
    };
  }
  if (parseDocument && !office && isTextAttachment(file.name, file.type)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error(t("Файл {{name}} должен быть в кодировке UTF-8.", { name: file.name }));
    }
    if (text.includes("\0")) {
      throw new Error(
        t("Файл {{name}} содержит двоичные данные и не может быть прочитан как текст.", {
          name: file.name,
        }),
      );
    }
    attachment.extractedText = text.slice(0, TEXT_ATTACHMENT_CHARS);
    attachment.documentInfo = {
      format: "text",
      totalUnits: 1,
      readUnits: 1,
      truncated: text.length > TEXT_ATTACHMENT_CHARS,
      warnings:
        text.length > TEXT_ATTACHMENT_CHARS
          ? [t("Прочитан начальный фрагмент файла; остальной текст не передан модели.")]
          : [],
    };
  }
  return attachment;
}

export function openPendingFile(
  file: File,
  open: (attachment: Attachment) => Promise<void>,
  onError: (notice: string) => void,
) {
  void fileToAttachment(file)
    .then(open)
    .catch((error) => onError(t("Не удалось открыть файл: {{value0}}", { value0: String(error) })));
}

export function fileGlyph(file: Pick<Attachment, "name" | "type">) {
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) return "PDF";
  const extension = file.name.split(".").pop() ?? "FILE";
  return extension.slice(0, 4).toUpperCase();
}

export function formatSize(bytes: number) {
  return bytes < 1024 * 1024
    ? t("{{value0}} КБ", { value0: Math.max(1, Math.round(bytes / 1024)) })
    : t("{{value0}} МБ", { value0: (bytes / 1024 / 1024).toFixed(1) });
}

export function resizeTextArea(element: HTMLTextAreaElement | null, maxHeight: number) {
  if (!element) return;
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, maxHeight)}px`;
  element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
}

export function contextLabelPosition(value: number, marks: number[]) {
  const fraction = (value - marks[0]) / (marks[marks.length - 1] - marks[0]);
  return { left: `calc(${fraction * 100}% + ${14 - 28 * fraction}px)` };
}

export function nearestChoice(value: number, choices: number[]) {
  return choices.reduce(
    (best, choice) => (Math.abs(choice - value) < Math.abs(best - value) ? choice : best),
    choices[0],
  );
}

export function projectFolders(project: Project) {
  const folders = project.folderPaths?.length
    ? project.folderPaths
    : project.rootPath
      ? [project.rootPath]
      : [];
  return [...new Set(folders)];
}

export function formatTokens(value: number) {
  return t("{{value0}} тыс.", { value0: Math.round(value / 1000) });
}

export function mergeProjectPaths(current: string[], added: string[]) {
  const paths = new Map<string, string>();
  for (const folder of [...current, ...added]) {
    const key = folder.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
    if (!paths.has(key)) paths.set(key, folder);
  }
  return [...paths.values()];
}

export function visibleProjectFolders(
  folders: ProjectChatFolder[],
  expanded: Record<string, boolean>,
  searching: boolean,
) {
  const children = new Map<string | null, ProjectChatFolder[]>();
  const ids = new Set(folders.map((folder) => folder.id));
  for (const folder of folders) {
    const parent = folder.parentId && ids.has(folder.parentId) ? folder.parentId : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(folder);
    else children.set(parent, [folder]);
  }
  const rows: { folder: ProjectChatFolder; depth: number; open: boolean }[] = [];
  const visited = new Set<string>();
  const stack = (children.get(null) ?? [])
    .slice()
    .reverse()
    .map((folder) => ({ folder, depth: 0 }));
  while (stack.length) {
    const item = stack.pop()!;
    if (visited.has(item.folder.id)) continue;
    visited.add(item.folder.id);
    const open = searching || !!expanded[item.folder.id];
    rows.push({ ...item, open });
    for (const folder of (children.get(item.folder.id) ?? []).slice().reverse()) {
      stack.push({ folder, depth: item.depth + 1 });
    }
  }
  return rows;
}
