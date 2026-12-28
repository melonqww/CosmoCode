import { useEffect, useRef, useState, type DragEvent, type RefObject } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
function mime(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  return (
    (
      {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        webp: "image/webp",
        gif: "image/gif",
        wav:"audio/wav", mp3:"audio/mpeg", m4a:"audio/mp4", ogg:"audio/ogg",
        opus:"audio/opus", flac:"audio/flac", webm:"video/webm", mp4:"video/mp4", aac:"audio/aac",
        pdf: "application/pdf",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        csv:"text/csv",tsv:"text/tab-separated-values",txt: "text/plain",
        md: "text/markdown",
      } as Record<string, string>
    )[extension ?? ""] ?? "application/octet-stream"
  );
}
export function useFileDrop(
  enabled: boolean,
  count: number,
  limit: number,
  onFiles: (files: File[]) => void,
  onError: (error: string) => void,
  target?: RefObject<HTMLElement | null>,
) {
  const [hover, setHover] = useState(false);
  const callbacks = useRef({ enabled, count, limit, onFiles, onError });
  callbacks.current = { enabled, count, limit, onFiles, onError };
  useEffect(() => {
    if (!enabled) setHover(false);
  }, [enabled]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const inside = (x: number, y: number) => {
      const bounds = (target?.current ?? (!target ? document.querySelector(".main-panel") : null))?.getBoundingClientRect();
      return !!bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    };
    try {
      void getCurrentWebviewWindow()
        .onDragDropEvent(({ payload }) => {
          if (payload.type === "leave") {
            setHover(false);
            return;
          }
          const over =
            callbacks.current.enabled &&
            inside(
              payload.position.x / window.devicePixelRatio,
              payload.position.y / window.devicePixelRatio,
            );
          if (payload.type !== "drop") {
            setHover(over);
            return;
          }
          setHover(false);
          if (!over) return;
          const { onFiles: receive, onError: report, count: attached, limit: maximum } = callbacks.current;
          const available = Math.max(0, maximum - attached);
          if (payload.paths.length > available)
            report(t("К одному сообщению можно прикрепить до {{count}} файлов.", { count: maximum }));
          void (async () => {
            const files: File[] = [];
            for (const path of payload.paths.slice(0, available)) {
              try {
                const result = await invoke<{ name: string; data: string; mimeType?:string }> ("read_dropped_file", { path });
                const bytes = Uint8Array.from(atob(result.data), (character) => character.charCodeAt(0));
                files.push(new File([bytes], result.name, { type: result.mimeType??mime(result.name) }));
              } catch (reason) {
                report(
                  t("Не удалось добавить файл {{name}}: {{error}}", {
                    name: path.split(/[\\/]/).pop(),
                    error: String(reason),
                  }),
                );
              }
            }
            if (files.length) receive(files);
          })();
        })
        .then((stop) => {
          if (disposed) stop();
          else unlisten = stop;
        })
        .catch(() => {});
    } catch {
      /* Browser preview uses DOM drag events below. */
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [target]);
  const handlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (enabled && event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setHover(true);
      }
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !event.dataTransfer.files.length) return;
      event.preventDefault();
      setHover(false);
      onFiles(Array.from(event.dataTransfer.files));
    },
  };
  return { hover, handlers };
}
