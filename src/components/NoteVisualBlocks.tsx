import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { noteVisualBlocks } from "../lib/personalNotes";
import { visualFingerprint } from "../lib/visualBlocks";
import { VisualBlockView } from "./chat/VisualBlocks";
import { VisualErrorBoundary } from "./chat/VisualErrorBoundary";
export function NoteVisualBlocks({
  html,
  scope,
  onRemove,
}: {
  html: string;
  scope: string;
  onRemove?: (index: number) => void;
}) {
  const { t } = useTranslation();
  const blocks = useMemo(() => noteVisualBlocks(html), [html]);
  return blocks.length ? (
    <div className="note-visual-blocks assistant-markdown">
      {blocks.map((block, index) => (
        <div className="note-saved-visual" key={visualFingerprint(block) + ":" + index}>
          <VisualErrorBoundary resetKey={JSON.stringify(block)}>
            <VisualBlockView block={block} scope={scope + ":" + index} />
          </VisualErrorBoundary>
          {onRemove && (
            <button
              type="button"
              className="note-remove-visual"
              onClick={() => onRemove(index)}
              aria-label={t("Удалить блок из заметки")}
              data-tooltip={t("Удалить блок из заметки")}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7M14 10v7" />
              </svg>
            </button>
          )}
        </div>
      ))}
    </div>
  ) : null;
}
