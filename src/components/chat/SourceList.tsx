import { t } from "../../i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import type { ToolSource } from "../../lib/chatLifecycle";
import { HoverPopover, MenuPages } from "../ui/HoverPopover";
import { LinkChip } from "./MessageLinkUI";
export function SourceList({ sources }: { sources: ToolSource[] }) {
  const [page, setPage] = useState(0),
    [error, setError] = useState("");
  const current = Math.min(page, Math.max(0, Math.ceil(sources.length / 4) - 1));
  async function open(url: string) {
    try {
      const parsed = new URL(url);
      if (["http:", "https:"].includes(parsed.protocol)) await openUrl(parsed.href);
    } catch {
      setError(t("Не удалось открыть источник."));
    }
  }
  if (!sources.length) return null;
  return (
    <HoverPopover className="source-menu-anchor" label={t("Источники поиска: ") + sources.length}>
      <strong>
        {t("Источники поиска ·")}
        {sources.length}
      </strong>
      <div className="message-links-list">
        {sources.slice(current * 4, current * 4 + 4).map((source) => (
          <div className="source-menu-entry" key={source.url}>
            <span className="source-menu-title">{source.title}</span>
            <LinkChip url={source.url} expanded />
            {source.author && <small>{source.author}</small>}
            {source.attribution && <small>{source.attribution}</small>}
            {source.image && (
              <button type="button" className="source-image-link" onClick={() => void open(source.image!)}>
                {t("Открыть изображение")}
              </button>
            )}
            {source.license && (
              <small>
                {t("Лицензия:")}
                {source.licenseUrl ? (
                  <a
                    href={source.licenseUrl}
                    onClick={(event) => {
                      event.preventDefault();
                      void open(source.licenseUrl!);
                    }}
                  >
                    {source.license}
                  </a>
                ) : (
                  source.license
                )}
              </small>
            )}
          </div>
        ))}
      </div>
      <MenuPages count={sources.length} page={current} onChange={setPage} />
      {error && <p role="alert">{error}</p>}
    </HoverPopover>
  );
}
