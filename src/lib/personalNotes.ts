import { parseVisualBlock, type VisualBlock } from "./visualBlocks";

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { saveNoteFileDraft, type DraftNoteFileBlock, type NoteFileBlock } from "./noteFileBlocks";
import { t } from "../i18n";
export type NoteFolder = { id: string; name: string; parentId?: string | null; pinned?: boolean };
export type NoteSummary = {
  fileBlockCount?: number;
  pinned?: boolean;
  id: string;
  title: string;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  sourceChatId?: string;
  sourceChatTitle?: string;
  sourceMessageId?: string;
  attachment?: { name: string; size: number; extension: string } | null;
};
export type PersonalNote = NoteSummary & { html: string };
export type NoteAttachment = { documentId: string } | { name: string; dataUrl: string };
export type NoteCapture = {
  html: string;
  title?: string;
  sourceChatId?: string;
  sourceChatTitle?: string;
  sourceMessageId?: string;
  attachment?: NoteAttachment;
};

export function plainNoteHtml(text: string) {
  return (
    "<p>" +
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>") +
    "</p>"
  );
}
export function sanitizeNoteHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("[data-cosmo-visual],[data-note-visual-block]").forEach((element) => {
    const block = parseVisualBlock(
      element.getAttribute("data-cosmo-visual") ?? element.getAttribute("data-note-visual-block") ?? "",
    );
    if (!block) {
      element.remove();
      return;
    }
    const marker = doc.createElement("div");
    marker.setAttribute("data-note-visual-block", JSON.stringify(block));
    marker.textContent = block.title || t("Визуальный блок");
    element.replaceWith(marker);
  });
  doc.querySelectorAll(".katex").forEach((element) => {
    const latex = element.querySelector("annotation")?.textContent;
    if (!latex || latex.length > 10000) return;
    const marker = doc.createElement("div");
    marker.setAttribute("data-note-visual-block", JSON.stringify({ type: "formula", latex }));
    marker.textContent = t("Формула");
    element.replaceWith(marker);
  });
  const seenBlocks = new Set<string>();
  doc.querySelectorAll("[data-note-file-block]").forEach((element) => {
    const id = element.getAttribute("data-note-file-block") ?? "";
    if (seenBlocks.has(id) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
      element.remove();
      return;
    }
    seenBlocks.add(id);
    const marker = doc.createElement("div");
    marker.setAttribute("data-note-file-block", id);
    element.replaceWith(marker);
  });
  const allowed = new Set([
    "P",
    "DIV",
    "BR",
    "SPAN",
    "STRONG",
    "B",
    "EM",
    "I",
    "U",
    "S",
    "STRIKE",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
    "PRE",
    "CODE",
    "TABLE",
    "THEAD",
    "TBODY",
    "TFOOT",
    "TR",
    "TH",
    "TD",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "A",
    "FONT",
  ]);
  doc
    .querySelectorAll(
      "script,style,iframe,object,embed,svg,math,button,input,textarea,select,.assistant-code-block>header,.message-links-flag",
    )
    .forEach((el) => el.remove());
  for (const el of [...doc.body.querySelectorAll("*")].reverse()) {
    if (!allowed.has(el.tagName)) {
      el.replaceWith(...el.childNodes);
      continue;
    }
    const visualData = el.getAttribute("data-note-visual-block");
    const blockId = el.getAttribute("data-note-file-block");
    const color =
      (el as HTMLElement).style.color || (el.tagName === "FONT" ? (el.getAttribute("color") ?? "") : "");

    const style = (el as HTMLElement).style;
    const align = style.textAlign;
    const weight = style.fontWeight,
      italic = style.fontStyle === "italic",
      underline = (style.textDecoration + " " + style.textDecorationLine).includes("underline"),
      struck = (style.textDecoration + " " + style.textDecorationLine).includes("line-through");
    for (const tag of [
      (weight === "bold" || Number(weight) >= 600) && !["B", "STRONG"].includes(el.tagName) ? "strong" : null,
      italic && !["I", "EM"].includes(el.tagName) ? "em" : null,
      underline && el.tagName !== "U" ? "u" : null,
      struck && !["S", "STRIKE"].includes(el.tagName) ? "s" : null,
    ]) {
      if (tag) {
        const wrapper = doc.createElement(tag);
        wrapper.append(...el.childNodes);
        el.append(wrapper);
      }
    }
    const span = el.getAttribute("colspan"),
      row = el.getAttribute("rowspan");

    for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
    if (blockId) el.setAttribute("data-note-file-block", blockId);
    if (visualData) el.setAttribute("data-note-visual-block", visualData);
    if (/^(#[a-f0-9]{3,8}|rgba?\([\d\s.,%]+\)|black|white|red|blue|green)$/i.test(color))
      (el as HTMLElement).style.color = color;
    if (["left", "center", "right"].includes(align)) (el as HTMLElement).style.textAlign = align;
    if (["TD", "TH"].includes(el.tagName)) {
      for (const [key, value] of [
        ["colspan", span],
        ["rowspan", row],
      ])
        if (value && /^\d{1,2}$/.test(value) && Number(value) > 0) el.setAttribute(key!, value);
    }
  }
  return doc.body.innerHTML;
}
export function noteHtmlWithoutFileMarkers(html: string) {
  const doc = new DOMParser().parseFromString(sanitizeNoteHtml(html), "text/html");
  doc.querySelectorAll("[data-note-file-block]").forEach((marker) => marker.remove());
  return doc.body.innerHTML;
}
export function noteText(html: string) {
  const el = document.createElement("div");
  el.innerHTML = sanitizeNoteHtml(html);
  el.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  el.querySelectorAll("td,th").forEach((node) => node.append("\t"));
  el.querySelectorAll("p,div,li,tr,pre,h1,h2,h3,h4,blockquote").forEach((node) => node.append("\n"));
  return (el.textContent || "")
    .replace(/\t\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
export function captureNoteSelection(element: HTMLElement): string {
  const selection = window.getSelection();
  if (selection && selection.rangeCount && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    if (element.contains(range.startContainer) && element.contains(range.endContainer)) {
      const holder = document.createElement("div");
      holder.append(range.cloneContents());
      const table = range.startContainer.parentElement?.closest("table");
      if (
        table &&
        element.contains(table) &&
        selection.toString().replace(/\s/g, "") === table.textContent?.replace(/\s/g, "")
      )
        return sanitizeNoteHtml(table.outerHTML);
      const html = holder.innerHTML;
      return sanitizeNoteHtml(
        /^\s*<(td|th|tr|tbody|thead)\b/i.test(html) ? "<table><tbody>" + html + "</tbody></table>" : html,
      );
    }
  }
  return sanitizeNoteHtml(element.innerHTML);
}
export async function copyNote(html: string) {
  const clean = sanitizeNoteHtml(html);
  if (typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([clean], { type: "text/html" }),
          "text/plain": new Blob([noteText(clean)], { type: "text/plain" }),
        }),
      ]);
      return;
    } catch {
      /* Plain text remains available if formatted clipboard data is unsupported. */
    }
  }
  await navigator.clipboard.writeText(noteText(clean));
}
export function usePersonalNotes() {
  const [notes, setNotes] = useState<NoteSummary[]>([]),
    [folders, setFolders] = useState<NoteFolder[]>([]);
  const [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve()),
    versions = useRef(new Map<string, number>());
  const pending = useRef(new Map<string, PersonalNote>()),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publish = (note: PersonalNote) => {
    const { html: _, ...summary } = note;
    setNotes((current) =>
      [summary, ...current.filter((item) => item.id !== note.id)].sort((a, b) => b.updatedAt - a.updatedAt),
    );
  };
  useEffect(() => {
    const changed = () => {
      void reload();
    };
    window.addEventListener("cosmocode-notes-changed", changed);
    return () => window.removeEventListener("cosmocode-notes-changed", changed);
  }, []);
  function serial<T>(action: () => Promise<T>): Promise<T> {
    const next = queue.current.then(action, action);
    queue.current = next.catch(() => {});
    return next;
  }
  async function reload() {
    setError("");
    try {
      const data = await invoke<{ notes: NoteSummary[]; folders: NoteFolder[] }>("list_personal_notes");
      setNotes(data.notes);
      setFolders(data.folders);
      setReady(true);
    } catch (reason) {
      setError(String(reason));
    }
  }
  async function flush() {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    let changes = [...pending.current.values()].map((note) => ({
      note,
      version: versions.current.get(note.id),
    }));
    pending.current.clear();
    await serial(async () => {
      const merged = new Map(changes.map((item) => [item.note.id, item]));
      for (const note of pending.current.values())
        merged.set(note.id, { note, version: versions.current.get(note.id) });
      pending.current.clear();
      changes = [...merged.values()];
      setSaving(changes.length > 0);
      try {
        for (let index = 0; index < changes.length; index++) {
          const { note, version } = changes[index];
          try {
            const saved = await invoke<PersonalNote>("save_personal_note", { note, attachment: null });
            if (versions.current.get(note.id) === version) publish(saved);
          } catch (reason) {
            for (const item of changes.slice(index))
              if (versions.current.get(item.note.id) === item.version && !pending.current.has(item.note.id))
                pending.current.set(item.note.id, item.note);
            throw reason;
          }
        }
        if (!pending.current.size) setError("");
      } catch (reason) {
        setError(String(reason));
        throw reason;
      } finally {
        setSaving(false);
      }
    });
  }
  useEffect(() => {
    void reload();
    const background = () => {
      if (document.visibilityState === "hidden") void flush().catch(() => {});
    };
    const pagehide = () => {
      void flush().catch(() => {});
    };
    document.addEventListener("visibilitychange", background);
    window.addEventListener("pagehide", pagehide);
    return () => {
      document.removeEventListener("visibilitychange", background);
      window.removeEventListener("pagehide", pagehide);
      if (timer.current) clearTimeout(timer.current);
      void flush().catch(() => {});
    };
  }, []);
  function update(note: PersonalNote) {
    note = { ...note, html: sanitizeNoteHtml(note.html), updatedAt: Date.now() };
    versions.current.set(note.id, (versions.current.get(note.id) ?? 0) + 1);
    pending.current.set(note.id, note);
    publish(note);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush().catch(() => {});
    }, 600);
  }
  async function create(capture: NoteCapture, folderId: string | null = null) {
    await flush();
    const { attachment, ...source } = capture;
    const note: PersonalNote = {
      ...source,
      id: crypto.randomUUID(),
      title: (capture.title || noteText(capture.html).split("\n")[0] || t("Новая заметка")).slice(0, 160),
      html: sanitizeNoteHtml(capture.html),
      folderId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const saved = await serial(() =>
      invoke<PersonalNote>("save_personal_note", { note, attachment: attachment ?? null }),
    );
    publish(saved);
    return saved;
  }
  async function saveWithFiles(note: PersonalNote, blocks: DraftNoteFileBlock[], original: NoteFileBlock[]) {
    await flush();
    const saved = await serial(() =>
      saveNoteFileDraft({ ...note, html: noteHtmlWithoutFileMarkers(note.html) }, blocks, original),
    );
    publish(saved);
    return saved;
  }
  async function saveNote(note: PersonalNote) {
    await flush();
    const saved = await serial(() =>
      invoke<PersonalNote>("save_personal_note", {
        note: { ...note, html: sanitizeNoteHtml(note.html) },
        attachment: null,
      }),
    );
    publish(saved);
    return saved;
  }
  async function load(id: string) {
    await flush();
    return invoke<PersonalNote>("personal_note_details", { id });
  }
  async function remove(id: string) {
    await flush();
    await serial(() => invoke("delete_personal_note", { id }));
    setNotes((current) => current.filter((note) => note.id !== id));
  }
  async function saveFolder(id: string, name: string, parentId: string | null = null) {
    await serial(() => invoke("save_note_folder", { id, name, parentId }));
    setFolders((current) => [
      ...current.filter((folder) => folder.id !== id),
      { id, name, parentId, pinned: current.find((item) => item.id === id)?.pinned ?? false },
    ]);
  }
  async function removeFolder(id: string) {
    await flush();
    await serial(() => invoke("delete_note_folder", { id }));
    setFolders((current) =>
      current
        .filter((folder) => folder.id !== id)
        .map((folder) =>
          folder.parentId === id
            ? { ...folder, parentId: current.find((item) => item.id === id)?.parentId ?? null }
            : folder,
        ),
    );
    setNotes((current) => current.map((note) => (note.folderId === id ? { ...note, folderId: null } : note)));
  }
  async function pinNote(id: string, pinned: boolean) {
    await flush();
    await serial(() => invoke("set_personal_note_pinned", { id, pinned }));
    setNotes((current) => current.map((note) => (note.id === id ? { ...note, pinned } : note)));
  }
  async function pinFolder(id: string, pinned: boolean) {
    await serial(() => invoke("set_note_folder_pinned", { id, pinned }));
    setFolders((current) => current.map((folder) => (folder.id === id ? { ...folder, pinned } : folder)));
  }
  return {
    saveWithFiles,
    saveNote,
    pinNote,
    pinFolder,
    notes,
    folders,
    ready,
    error,
    saving,
    reload,
    flush,
    update,
    create,
    load,
    remove,
    saveFolder,
    removeFolder,
  };
}
export type PersonalNotesStore = ReturnType<typeof usePersonalNotes>;

export function visualNoteHtml(block: VisualBlock) {
  const marker = document.createElement("div");
  marker.setAttribute("data-note-visual-block", JSON.stringify(block));
  marker.textContent = block.title || t("Визуальный блок");
  return marker.outerHTML;
}
export function noteVisualBlocks(html: string): VisualBlock[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("[data-note-visual-block]")].flatMap((marker) => {
    const block = parseVisualBlock(marker.getAttribute("data-note-visual-block") ?? "");
    return block ? [block] : [];
  });
}
export function noteTextHtml(html: string) {
  const doc = new DOMParser().parseFromString(noteHtmlWithoutFileMarkers(html), "text/html");
  doc.querySelectorAll("[data-note-visual-block]").forEach((marker) => marker.remove());
  return doc.body.innerHTML;
}
export function appendNoteVisualBlocks(html: string, original: string) {
  return sanitizeNoteHtml(html + noteVisualBlocks(original).map(visualNoteHtml).join(""));
}
export function captureNoteVisualBlock(target: EventTarget | null): { html: string; title?: string } | null {
  if (!(target instanceof Element)) return null;
  const holder = target.closest("[data-cosmo-visual]");
  if (!holder) {
    const formula = target.closest(".katex,.katex-display");
    const latex = formula?.querySelector("annotation")?.textContent;
    if (latex && latex.length <= 10000)
      return { html: visualNoteHtml({ type: "formula", latex }), title: t("Формула") };
    return null;
  }
  const block = parseVisualBlock(holder.getAttribute("data-cosmo-visual") ?? "");
  return block ? { html: visualNoteHtml(block), title: block.title } : null;
}

export function removeNoteVisualBlock(html: string, index: number) {
  const doc = new DOMParser().parseFromString(sanitizeNoteHtml(html), "text/html");
  doc.querySelectorAll("[data-note-visual-block]")[index]?.remove();
  return doc.body.innerHTML;
}
