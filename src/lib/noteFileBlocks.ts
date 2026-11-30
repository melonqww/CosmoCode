import { invoke } from "@tauri-apps/api/core";
import type { NoteAttachment } from "./personalNotes";

/** Metadata only: file bytes stay on disk and are never loaded with the notes feed. */
export type NoteFileBlock = {
  id: string;
  noteId: string;
  name: string;
  extension: string;
  size: number;
  width: number;
  height: number;
  position: number;
  createdAt: number;
  placement: "inline" | "footer";
  alignment: "left" | "center" | "right";
  x?: number;
  left?: number;
  y?: number;
  preset?: "row" | "square" | "rectangle";
};
export type NoteFileBlockPage = { blocks: NoteFileBlock[]; hasMore: boolean };
export type NoteFileBlockLayout = Pick<NoteFileBlock, "width" | "height" | "position">;
const queues = new Map<string, Promise<unknown>>();
function serial<T>(noteId: string, action: () => Promise<T>): Promise<T> {
  const task = (queues.get(noteId) ?? Promise.resolve()).then(action, action);
  queues.set(noteId, task);
  const cleanup = () => {
    if (queues.get(noteId) === task) queues.delete(noteId);
  };
  void task.then(cleanup, cleanup);
  return task;
}
function dimensions(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 80 ||
    width > 4096 ||
    height < 48 ||
    height > 4096
  )
    throw new Error("Invalid file block dimensions");
}
export function listNoteFileBlocks(noteId: string, offset = 0, limit = 100) {
  return serial(noteId, () => invoke<NoteFileBlockPage>("list_note_file_blocks", { noteId, offset, limit }));
}
export function addNoteFileBlock(noteId: string, attachment: NoteAttachment, width = 320, height = 180) {
  dimensions(width, height);
  return serial(noteId, () =>
    invoke<NoteFileBlock>("add_note_file_block", {
      noteId,
      id: crypto.randomUUID(),
      attachment,
      width,
      height,
    }),
  );
}
/** Read files sequentially; no UI or batch-size limit is imposed by this layer. */
export function addNoteFile(noteId: string, file: File, width = 320, height = 180) {
  dimensions(width, height);
  if (file.size > 25 * 1024 * 1024) return Promise.reject(new Error("File exceeds 25 MB"));
  return serial(noteId, async () => {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("Cannot read file"));
      reader.onabort = () => reject(new Error("File read cancelled"));
      reader.readAsDataURL(file);
    });
    return invoke<NoteFileBlock>("add_note_file_block", {
      noteId,
      id: crypto.randomUUID(),
      attachment: { name: file.name, dataUrl },
      width,
      height,
    });
  });
}
export function updateNoteFileBlock(noteId: string, id: string, layout: NoteFileBlockLayout) {
  dimensions(layout.width, layout.height);
  if (!Number.isSafeInteger(layout.position) || layout.position < 0)
    throw new Error("Invalid file block position");
  return serial(noteId, () => invoke<NoteFileBlock>("update_note_file_block", { noteId, id, ...layout }));
}
export function removeNoteFileBlock(noteId: string, id: string) {
  return serial(noteId, () => invoke<void>("remove_note_file_block", { noteId, id }));
}
export function openNoteFileBlock(noteId: string, id: string) {
  return serial(noteId, () => invoke<void>("open_note_file_block", { noteId, id }));
}
export function exportNoteFileBlock(noteId: string, id: string, destination: string) {
  return serial(noteId, () => invoke<void>("export_note_file_block", { noteId, id, destination }));
}

export type DraftNoteFileBlock = NoteFileBlock & { file?: File };

export async function saveNoteFileDraft(
  note: import("./personalNotes").PersonalNote,
  blocks: DraftNoteFileBlock[],
  original: NoteFileBlock[],
) {
  const staged: string[] = [];
  try {
    for (const block of blocks) {
      if (!block.file) continue;
      if (block.file.size > 25 * 1024 * 1024) throw new Error("File exceeds 25 MB");
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error("Cannot read file"));
        reader.onabort = () => reject(new Error("File read cancelled"));
        reader.readAsDataURL(block.file!);
      });
      await invoke<NoteFileBlock>("add_note_file_block", {
        noteId: note.id,
        id: block.id,
        attachment: { name: block.file.name, dataUrl },
        width: block.width,
        height: block.height,
        staged: true,
      });
      staged.push(block.id);
    }
    return await invoke<import("./personalNotes").PersonalNote>("commit_note_file_blocks", {
      note,
      layouts: blocks.map((block, position) => ({
        id: block.id,
        width: block.width,
        height: block.height,
        position,
        placement: block.placement,
        alignment: block.alignment,
        left: block.left,
        x: block.x ?? (block.alignment === "right" ? 1 : block.alignment === "center" ? 0.5 : 0),
        y: block.y ?? block.position * 150,
        preset: block.preset ?? "rectangle",
      })),
      removed: original
        .filter((block) => !blocks.some((item) => item.id === block.id))
        .map((block) => block.id),
    });
  } catch (reason) {
    const cleanupErrors: string[] = [];
    for (const id of staged) {
      try {
        await removeNoteFileBlock(note.id, id);
      } catch (error) {
        cleanupErrors.push(String(error));
      }
    }
    if (cleanupErrors.length) throw new Error(String(reason) + "; " + cleanupErrors.join("; "));
    throw reason;
  }
}
export async function loadAllNoteFileBlocks(noteId: string) {
  const blocks: NoteFileBlock[] = [];
  let offset = 0;
  for (;;) {
    const page = await listNoteFileBlocks(noteId, offset);
    blocks.push(...page.blocks);
    if (!page.hasMore) return blocks;
    offset += page.blocks.length;
  }
}

/** Read only supported raster images; callers release their preview URLs on unmount. */
export async function readNoteFileImage(noteId: string, id: string): Promise<Blob> {
  const image = await invoke<{ mime: string; base64: string }>("read_note_file_image", { noteId, id });
  const decoded = atob(image.base64),
    bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return new Blob([bytes], { type: image.mime });
}
