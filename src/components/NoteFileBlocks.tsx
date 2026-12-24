import { closeIconMarkup } from "./ui/CloseIcon";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { t } from "../i18n";
import {
  openNoteFileBlock,
  exportNoteFileBlock,
  readNoteFileImage,
  type DraftNoteFileBlock,
} from "../lib/noteFileBlocks";
export type FilePreset = "row" | "square" | "rectangle";
export const filePresets: Record<FilePreset, { width: number; height: number }> = {
  row: { width: 360, height: 56 },
  square: { width: 180, height: 180 },
  rectangle: { width: 320, height: 128 },
};
export type FileBlockActions = {
  onChange?: (id: string, changes: Partial<DraftNoteFileBlock>) => void;
  onRemove?: (id: string) => void;
  onMode?: (id: string) => void;
  canvas?: () => HTMLElement | null;
  onError: (message: string) => void;
};
const icons = {
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h5"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9M10 4H4v16h16v-6"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4"/>',
  size: '<path d="M8 3H3v5m0-5 7 7M16 21h5v-5m0 5-7-7"/>',
  overlay:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="11" y="9" width="8" height="7" rx="1"/>',
  footer: '<path d="M4 5h16M4 9h12"/><rect x="4" y="14" width="16" height="6" rx="1"/>',
  remove: "",
  grip: '<path d="M12 3v18M3 12h18m-12-6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  corner: '<path d="M10 20h10V10M20 20l-8-8"/>',
  row: '<rect x="3" y="9" width="18" height="6" rx="1"/>',
  square: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
  rectangle: '<rect x="3" y="6" width="18" height="12" rx="1"/>',
};
function icon(name: keyof typeof icons) {
  if (name === "remove") return closeIconMarkup();
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + icons[name] + "</svg>";
}
function button(label: string, name: keyof typeof icons, action: () => void) {
  const node = document.createElement("button");
  node.type = "button";
  node.innerHTML = icon(name);
  node.setAttribute("aria-label", label);
  node.dataset.tooltip = label;
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    action();
  });
  return node;
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function dragFile(host: HTMLElement, block: DraftNoteFileBlock, actions: FileBlockActions) {
  host.onpointerdown = (event) => {
    const target = event.target as Element;
    if (event.button !== 0 || (target.closest("button") && !target.closest("[data-file-grip]"))) return;
    const canvas = actions.canvas?.();
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = host.getBoundingClientRect(),
      dx = event.clientX - rect.left,
      dy = event.clientY - rect.top,
      startX = event.clientX,
      startY = event.clientY;
    const oldMinimum = canvas.style.minHeight;
    let moving = false,
      left = 0,
      top = 0,
      translateX = 0,
      translateY = 0;
    host.setPointerCapture(event.pointerId);
    host.onpointermove = (move) => {
      if (!moving && Math.hypot(move.clientX - startX, move.clientY - startY) < 4) return;
      moving = true;
      host.classList.add("is-moving");
      const area = canvas.getBoundingClientRect();
      left = clamp(move.clientX - dx - area.left, 0, Math.max(0, area.width - rect.width));
      top = clamp(move.clientY - dy - area.top, 0, 1_000_000);
      const current = host.getBoundingClientRect();
      translateX = area.left + left - (current.left - translateX);
      translateY = area.top + top - (current.top - translateY);
      host.style.transform = "translate(" + translateX + "px," + translateY + "px)";
      if (top + rect.height + 16 > canvas.offsetHeight)
        canvas.style.minHeight =
          Math.min(1_000_000, Math.max(canvas.offsetHeight, top + rect.height + 16)) + "px";
    };
    const finish = (cancelled: boolean) => {
      if (moving && !cancelled) {
        const area = canvas.getBoundingClientRect(),
          current = host.getBoundingClientRect();
        left = clamp(current.left - area.left, 0, Math.max(0, canvas.clientWidth - current.width));
        top = clamp(current.top - area.top, 0, 1_000_000);
      }
      host.onpointermove = null;
      host.onpointerup = null;
      host.onpointercancel = null;
      host.style.transform = "";
      host.classList.remove("is-moving");
      canvas.style.minHeight = oldMinimum;
      if (host.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId);
      if (moving && !cancelled) actions.onChange?.(block.id, { placement: "inline", left, y: top });
    };
    host.onpointerup = () => finish(false);
    host.onpointercancel = () => finish(true);
  };
}
function imagePreview(host: HTMLElement, block: DraftNoteFileBlock) {
  if (!["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(block.extension.toLowerCase())) return () => {};
  const img = document.createElement("img");
  img.className = "note-file-preview";
  img.alt = block.name;
  img.decoding = "async";
  img.draggable = false;
  let alive = true,
    url: string | undefined,
    started = false;
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect();
      void load();
    }
  });
  const load = async () => {
    if (started) return;
    started = true;
    try {
      const blob = block.file ?? (await readNoteFileImage(block.noteId, block.id));
      if (!alive) return;
      url = URL.createObjectURL(blob);
      img.src = url;
    } catch {
      /* Keep the filename if the image is unavailable. */
    }
  };
  img.onload = () => {
    if (alive) {
      host.classList.add("has-image");
      host.prepend(img);
    }
  };
  img.onerror = () => {
    host.classList.remove("has-image");
    img.remove();
    if (url) {
      URL.revokeObjectURL(url);
      url = undefined;
    }
  };
  observer.observe(host);
  return () => {
    alive = false;
    observer.disconnect();
    img.onload = null;
    img.onerror = null;
    if (url) URL.revokeObjectURL(url);
  };
}
export function drawNoteFileCard(
  host: HTMLElement,
  block: DraftNoteFileBlock,
  editing: boolean,
  actions: FileBlockActions,
) {
  host.replaceChildren();
  host.className = "note-file-card " + (editing ? "is-editable" : "");
  host.contentEditable = "false";
  host.draggable = false;
  host.ondragstart = (event) => event.preventDefault();
  const preset = block.preset ?? "rectangle",
    dimensions = filePresets[preset];
  host.dataset.preset = preset;
  host.style.width = dimensions.width + "px";
  host.style.height = dimensions.height + "px";
  host.style.minHeight = "0";
  host.style.maxWidth = "100%";
  const info = document.createElement("div");
  info.className = "note-file-info";
  const fileIcon = document.createElement("span");
  fileIcon.className = "note-file-icon";
  fileIcon.innerHTML = icon("file");
  const names = document.createElement("div"),
    title = document.createElement("strong"),
    detail = document.createElement("small");
  title.textContent = block.name;
  detail.textContent = (block.size / 1024 / 1024).toFixed(2) + " " + t("МБ");
  names.append(title, detail);
  info.append(fileIcon, names);
  host.append(info);
  const controls = document.createElement("div");
  controls.className = "note-file-controls";
  if (!block.file) {
    controls.append(
      button(t("Открыть"), "open", () => {
        void openNoteFileBlock(block.noteId, block.id).catch((reason) => actions.onError(String(reason)));
      }),
    );
    controls.append(
      button(t("Сохранить как…"), "download", () => {
        void (async () => {
          try {
            const destination = await save({ defaultPath: block.name, title: t("Сохранить как…") });
            if (destination) await exportNoteFileBlock(block.noteId, block.id, destination);
          } catch (reason) {
            actions.onError(String(reason));
          }
        })();
      }),
    );
  }
  if (editing) {
    const grip = button(t("Переместить файл"), "grip", () => {});
    grip.dataset.fileGrip = "true";
    grip.className = "note-file-grip";
    grip.onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const area = actions.canvas?.(),
        available = Math.max(0, (area?.clientWidth ?? 360) - dimensions.width),
        left =
          block.left ??
          available * (block.x ?? (block.alignment === "right" ? 1 : block.alignment === "center" ? 0.5 : 0)),
        y = block.y ?? block.position * 150;
      actions.onChange?.(block.id, {
        placement: "inline",
        left: clamp(
          left + (event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0),
          0,
          available,
        ),
        y: clamp(y + (event.key === "ArrowUp" ? -10 : event.key === "ArrowDown" ? 10 : 0), 0, 1_000_000),
      });
    };
    host.append(grip);
    const menu = document.createElement("div");
    menu.className = "note-file-size-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    const sizeButton = button(t("Размер файла"), "size", () => {
      menu.hidden = !menu.hidden;
      sizeButton.setAttribute("aria-expanded", String(!menu.hidden));
      if (!menu.hidden) menu.querySelector<HTMLButtonElement>("button")?.focus();
    });
    sizeButton.setAttribute("aria-haspopup", "menu");
    sizeButton.setAttribute("aria-expanded", "false");
    for (const value of ["row", "square", "rectangle"] as const) {
      const label = t(value === "row" ? "Строка" : value === "square" ? "Квадрат" : "Прямоугольник");
      const option = button(label, value, () =>
        actions.onChange?.(block.id, { preset: value, ...filePresets[value] }),
      );
      option.setAttribute("role", "menuitemradio");
      option.setAttribute("aria-checked", String(value === preset));
      const text = document.createElement("span");
      text.textContent = label;
      option.append(text);
      menu.append(option);
    }
    menu.onkeydown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        menu.hidden = true;
        sizeButton.setAttribute("aria-expanded", "false");
        sizeButton.focus();
      }
    };
    controls.append(
      sizeButton,
      button(
        t(block.placement === "inline" ? "Под заметкой" : "Поверх текста"),
        block.placement === "inline" ? "footer" : "overlay",
        () => actions.onMode?.(block.id),
      ),
      button(t("Убрать файл"), "remove", () => actions.onRemove?.(block.id)),
    );
    host.append(menu);
    const resize = button(t("Изменить размер"), "corner", () => {});
    resize.className = "note-file-resize";
    resize.onpointerdown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX,
        startY = event.clientY,
        startWidth = dimensions.width,
        startHeight = dimensions.height;
      let next: FilePreset = preset;
      resize.setPointerCapture(event.pointerId);
      resize.onpointermove = (move) => {
        const width = startWidth + move.clientX - startX,
          height = startHeight + move.clientY - startY;
        next = height < 90 ? "row" : width < 245 ? "square" : "rectangle";
        host.dataset.preset = next;
        host.style.width = filePresets[next].width + "px";
        host.style.height = filePresets[next].height + "px";
      };
      const finish = (cancelled: boolean) => {
        resize.onpointermove = null;
        resize.onpointerup = null;
        resize.onpointercancel = null;
        if (resize.hasPointerCapture(event.pointerId)) resize.releasePointerCapture(event.pointerId);
        if (cancelled) {
          host.dataset.preset = preset;
          host.style.width = dimensions.width + "px";
          host.style.height = dimensions.height + "px";
        } else actions.onChange?.(block.id, { preset: next, ...filePresets[next] });
      };
      resize.onpointerup = () => finish(false);
      resize.onpointercancel = () => finish(true);
    };
    host.append(resize);
    dragFile(host, block, actions);
  } else host.onpointerdown = null;
  host.append(controls);
  return imagePreview(host, block);
}
export function NoteFileCard({
  block,
  editing,
  actions,
}: {
  block: DraftNoteFileBlock;
  editing: boolean;
  actions: FileBlockActions;
}) {
  const host = useRef<HTMLDivElement>(null),
    latest = useRef(actions);
  latest.current = actions;
  useLayoutEffect(() => {
    if (host.current)
      return drawNoteFileCard(host.current, block, editing, {
        onChange: (id, changes) => latest.current.onChange?.(id, changes),
        onRemove: (id) => latest.current.onRemove?.(id),
        onMode: (id) => latest.current.onMode?.(id),
        canvas: () => latest.current.canvas?.() ?? null,
        onError: (message) => latest.current.onError(message),
      });
  }, [block, editing]);
  return <div ref={host} />;
}
export function FloatingNoteFiles({
  blocks,
  editing,
  actions,
  canvas,
}: {
  blocks: DraftNoteFileBlock[];
  editing: boolean;
  actions: FileBlockActions;
  canvas: RefObject<HTMLDivElement | null>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Parent DOM is already mounted here, but its React ref may attach after this child layout effect.
    const area = layer.current?.parentElement ?? canvas.current;
    if (!area || !layer.current) return;
    const place = () => {
      const width = area.clientWidth;
      for (const node of layer.current!.querySelectorAll<HTMLElement>("[data-floating-file]")) {
        const block = blocks.find((item) => item.id === node.dataset.floatingFile);
        if (!block) continue;
        const size = filePresets[block.preset ?? "rectangle"];
        const available = Math.max(0, width - Math.min(width, size.width));
        node.style.left =
          clamp(
            block.left ??
              available *
                (block.x ?? (block.alignment === "right" ? 1 : block.alignment === "center" ? 0.5 : 0)),
            0,
            available,
          ) + "px";
        node.style.top = (block.y ?? block.position * 150) + "px";
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(area);
    return () => observer.disconnect();
  }, [blocks, canvas]);
  return (
    <div className="note-floating-layer" ref={layer}>
      {blocks
        .filter((block) => block.placement === "inline")
        .map((block) => (
          <div key={block.id} data-floating-file={block.id} className="note-floating-file">
            <NoteFileCard block={block} editing={editing} actions={actions} />
          </div>
        ))}
    </div>
  );
}
