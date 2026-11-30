import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import type { NoteSummary, PersonalNote, PersonalNotesStore } from "../../lib/personalNotes";
import { NoteEditor, type NoteSource } from "./NoteEditor";

export function NoteFeedItem({
  summary,
  initial,
  store,
  source,
  onSource,
  onDelete,
  onError,
  onEdit,
}: {
  summary: NoteSummary;
  initial: PersonalNote | null;
  store: PersonalNotesStore;
  onEdit: () => void;
  source: NoteSource;
  onSource: () => void;
  onDelete: () => void;
  onError: (message: string) => void;
}) {
  const [note, setNote] = useState<PersonalNote | null>(initial),
    [error, setError] = useState("");
  const holder = useRef<HTMLDivElement>(null),
    loadRef = useRef(store.load);
  loadRef.current = store.load;
  useEffect(() => {
    if (initial) {
      setNote(initial);
      return;
    }
    let alive = true,
      started = false;
    async function load() {
      if (started) return;
      started = true;
      try {
        const result = await loadRef.current(summary.id);
        if (alive) setNote(result);
      } catch (reason) {
        if (alive) setError(String(reason));
      }
    }
    const element = holder.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void load();
        }
      },
      { root: element.closest(".notes-feed"), rootMargin: "400px" },
    );
    observer.observe(element);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [summary.id, summary.updatedAt, initial]);
  return (
    <div ref={holder} className="note-feed-item">
      {note ? (
        <NoteEditor
          note={{ ...note, folderId: summary.folderId, pinned: summary.pinned }}
          initiallyEditing={!!initial}
          folders={store.folders}
          saving={store.saving}
          onEdit={onEdit}
          onPin={() =>
            void store.pinNote(summary.id, !summary.pinned).catch((reason) => onError(String(reason)))
          }
          onChange={store.update}
          onFlush={() => void store.flush().catch(() => {})}
          source={source}
          onSource={onSource}
          onDelete={onDelete}
          onError={onError}
        />
      ) : error ? (
        <div className="notes-error" role="alert">
          {error}
          <button
            onClick={() => {
              setError("");
              void loadRef.current(summary.id).then(setNote, (reason) => setError(String(reason)));
            }}
          >
            {t("Попробовать снова")}
          </button>
        </div>
      ) : (
        <div className="note-feed-placeholder">
          <strong>{summary.title}</strong>
          <span>{t("Открываем заметку…")}</span>
        </div>
      )}
    </div>
  );
}
