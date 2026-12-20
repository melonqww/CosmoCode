import { invoke } from "@tauri-apps/api/core";
import { obsidianToolNames, obsidianWrites } from "./catalog";

export type ObsidianToolScope = { vaultPath: string; attachments?: { name: string; dataUrl: string }[]; readOnly?: boolean };

// The root comes from the selected vault, never from model arguments.
// Native vault handlers independently validate canonical paths.
export async function executeObsidianTool(name: string, args: Record<string, unknown>, scope: ObsidianToolScope) {
  if (!scope.vaultPath) throw Error("Obsidian Vault unavailable");
  if (!obsidianToolNames.has(name)) throw Error("Unknown Obsidian tool");
  if (scope.readOnly && obsidianWrites.has(name)) throw Error("Obsidian write is unavailable in read-only execution");
  let title = name;
  let result: Record<string, unknown> | undefined;
  let mutatedPath: string | null = null;
  if (name === "obsidian_list_notes") {
    const listing = await invoke<{
      vaultName: string;
      entries: Array<{ name: string; relativePath: string; isDirectory: boolean }>;
    }>("obsidian_list_vault", { root: scope.vaultPath });
    result = {
      vaultName: listing.vaultName,
      totalEntries: listing.entries.length,
      folders: listing.entries.filter((e) => e.isDirectory).map((e) => e.relativePath),
      entries: listing.entries
        .slice(0, 250)
        .map((e) => ({ path: e.relativePath, isDirectory: e.isDirectory })),
    };
    title = "Список заметок Obsidian";
  } else if (name === "obsidian_search_notes") {
    const hits = await invoke<Array<{ name: string; relativePath: string; snippet: string }>>(
      "obsidian_search_vault",
      { root: scope.vaultPath, query: String(args.query ?? "") },
    );
    result = { hits: hits.slice(0, 25) };
    title = "Поиск в Obsidian";
  } else if (name === "obsidian_read_note") {
    const content = await invoke<string>("obsidian_read_note", {
      root: scope.vaultPath,
      relativePath: String(args.relativePath ?? ""),
    });
    result = {
      relativePath: String(args.relativePath ?? ""),
      content: content.slice(0, 32000),
      truncated: content.length > 32000,
    };
    title = "Чтение заметки Obsidian";
  } else if (name === "obsidian_write_note") {
    const savedPath = await invoke<string>("obsidian_write_note", {
      root: scope.vaultPath,
      relativePath: String(args.relativePath ?? ""),
      content: String(args.content ?? ""),
    });
    mutatedPath = savedPath;
    result = { saved: true, relativePath: savedPath };
    title = "Запись заметки Obsidian";
  } else if (name === "obsidian_append_note") {
    const rel = String(args.relativePath ?? "");
    const addition = String(args.addition ?? "");
    const savedPath = await invoke<string>("obsidian_append_note", { root: scope.vaultPath, relativePath: rel, addition });
    mutatedPath = savedPath;
    result = { appended: true, relativePath: savedPath };
    title = "Дополнение заметки Obsidian";
  } else if (name === "obsidian_create_folder") {
    const created = await invoke<string>("obsidian_create_folder", {
      root: scope.vaultPath,
      relativePath: String(args.relativePath ?? ""),
    });
    mutatedPath = created;
    result = { created: true, relativePath: created };
    title = "Создание папки Obsidian";
  } else {
    const notePath = String(args.notePath ?? "");
    const wanted = String(args.attachmentName ?? "").trim().toLowerCase();
    const caption = String(args.caption ?? "").trim();
    const available = scope.attachments ?? [];
    const chosen =
      (wanted
        ? available.find((item) => item.name.toLowerCase().includes(wanted))
        : available[0]) ?? available[0];
    if (!chosen || !chosen.dataUrl) {
      throw new Error(
        "There is no attached image in the current message. Ask the user to attach an image.",
      );
    }
    const assetPath = await invoke<string>("obsidian_save_asset", {
      root: scope.vaultPath,
      filename: chosen.name || "image.png",
      dataBase64: chosen.dataUrl,
    });
    const embed = `${caption ? `${caption}\n` : ""}![[${assetPath}]]`;
    const savedPath = await invoke<string>("obsidian_append_note", { root: scope.vaultPath, relativePath: notePath, addition: embed });
    mutatedPath = savedPath;
    result = { attached: true, assetPath, notePath: savedPath };
    title = "Прикрепление фото к заметке";
  }
  if (!result) throw Error("Unknown Obsidian tool");
  if (mutatedPath && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("cosmocode-obsidian-changed", { detail: { root: scope.vaultPath, path: mutatedPath } }));
  }
  result.verification = { status: "verified" };
  return { result, mutatedPath, title };
}
