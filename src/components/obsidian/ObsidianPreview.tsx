import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openExternalUrl } from "../../lib/externalUrl";
import { t } from "../../i18n";
import { parseFrontmatter, toggleCheckboxAtIndex } from "../../lib/obsidianMarkdown";
import { CopyIcon } from "../app/AppIcons";

function NoteCodeBlock({code, language}: {code: string; language: string}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  useEffect(()=>{
    if(copyState==="idle")return;
    const timer=setTimeout(()=>setCopyState("idle"),2000);
    return ()=>clearTimeout(timer);
  },[copyState]);
  const label=t(copyState==="copied"?"Скопировано":copyState==="error"?"Не удалось скопировать":"Скопировать код");
  return <div className="obsidian-code-container">
    <button type="button" className="obsidian-code-copy" aria-label={label} data-tooltip={label} onClick={()=>{void navigator.clipboard.writeText(code).then(()=>setCopyState("copied")).catch(()=>setCopyState("error"));}}>{copyState==="copied"?"✓":<CopyIcon />}</button>
    <pre className="obsidian-code-block" data-lang={language || undefined}><code>{code}</code></pre>
  </div>;
}

function VaultImage({ vaultPath, reference, alt }: { vaultPath: string; reference: string; alt?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setSrc(null);
    setFailed(false);
    void invoke<string>("obsidian_read_asset", { root: vaultPath, reference })
      .then((dataUrl) => {
        if (alive) setSrc(dataUrl);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [vaultPath, reference]);

  if (failed) {
    return <span className="obsidian-embed-missing">[{t("Файл не найден")}: {reference}]</span>;
  }
  if (!src) {
    return <span className="obsidian-embed-loading">{t("Загрузка изображения…")}</span>;
  }
  return <img className="obsidian-embed-image" src={src} alt={alt || reference} />;
}

const CALLOUT_LABELS: Record<string, { label: string; kind: string }> = {
  note: { label: "Заметка", kind: "info" },
  info: { label: "Инфо", kind: "info" },
  tip: { label: "Совет", kind: "tip" },
  hint: { label: "Подсказка", kind: "tip" },
  important: { label: "Важно", kind: "tip" },
  warning: { label: "Внимание", kind: "warning" },
  caution: { label: "Осторожно", kind: "warning" },
  danger: { label: "Опасно", kind: "danger" },
  bug: { label: "Ошибка", kind: "danger" },
  example: { label: "Пример", kind: "info" },
  quote: { label: "Цитата", kind: "quote" },
};

function renderInline(
  text: string,
  vaultPath: string,
  onOpenWikilink: (target: string) => void,
  onSelectTag: (tag: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|==([^=]+)==|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|(?:^|\s)(#[A-Za-zА-Яа-яЁё0-9_/-]+))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const key = `inl-${keyCounter++}`;
    if (match[2]) {
      const ref = match[2].trim();
      const alias = match[3]?.trim();
      if (/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(ref)) {
        nodes.push(<VaultImage key={key} vaultPath={vaultPath} reference={ref} alt={alias} />);
      } else {
        nodes.push(
          <button
            key={key}
            type="button"
            className="obsidian-wikilink"
            onClick={() => onOpenWikilink(ref)}
          >
            {alias || ref}
          </button>,
        );
      }
    } else if (match[4]) {
      const target = match[4].trim();
      const label = match[5]?.trim() || target;
      nodes.push(
        <button
          key={key}
          type="button"
          className="obsidian-wikilink"
          onClick={() => onOpenWikilink(target)}
        >
          {label}
        </button>,
      );
    } else if (match[7]) {
      const alt = match[6] ?? "";
      const ref = match[7].trim();
      if (/^https?:\/\//i.test(ref)) {
        nodes.push(<img key={key} className="obsidian-embed-image" src={ref} alt={alt} />);
      } else {
        nodes.push(<VaultImage key={key} vaultPath={vaultPath} reference={ref} alt={alt} />);
      }
    } else if (match[8] && match[9]) {
      const label = match[8];
      const href = match[9];
      nodes.push(
        <a
          key={key}
          href={href}
          className="obsidian-ext-link"
          onClick={(event) => {
            event.preventDefault();
            void openExternalUrl(href).catch(() => {});
          }}
        >
          {label}
        </a>,
      );
    } else if (match[10]) {
      nodes.push(
        <mark key={key} className="obsidian-highlight">
          {match[10]}
        </mark>,
      );
    } else if (match[11]) {
      nodes.push(
        <code key={key} className="obsidian-inline-code">
          {match[11]}
        </code>,
      );
    } else if (match[12]) {
      nodes.push(<strong key={key}>{match[12]}</strong>);
    } else if (match[13]) {
      nodes.push(<em key={key}>{match[13]}</em>);
    } else if (match[14]) {
      const full = match[0];
      const tag = match[14];
      const leading = full.slice(0, full.length - tag.length);
      if (leading) nodes.push(leading);
      nodes.push(
        <button
          key={key}
          type="button"
          className="obsidian-tag-pill"
          onClick={() => onSelectTag(tag)}
        >
          {tag}
        </button>,
      );
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function ObsidianPreview({
  markdown,
  vaultPath,
  onChangeMarkdown,
  onOpenWikilink,
  onSelectTag,
}: {
  markdown: string;
  vaultPath: string;
  onChangeMarkdown: (next: string) => void;
  onOpenWikilink: (target: string) => void;
  onSelectTag: (tag: string) => void;
}) {
  const { body } = parseFrontmatter(markdown);
  const lines = body.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let checkboxCounter = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      const lang = fence[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <NoteCodeBlock key={`code-${i}`} code={codeLines.join("\n")} language={lang} />,
      );
      continue;
    }

    // Callout: > [!type] Title
    const callout = line.match(/^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/);
    if (callout) {
      const typeKey = callout[1].toLowerCase();
      const meta = CALLOUT_LABELS[typeKey] ?? { label: callout[1], kind: "info" };
      const title = callout[2].trim() || t(meta.label);
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].startsWith(">")) {
        bodyLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <div key={`callout-${i}`} className={`obsidian-callout is-${meta.kind}`}>
          <div className="obsidian-callout-title">{title}</div>
          {bodyLines.length > 0 && (
            <div className="obsidian-callout-body">
              {bodyLines.map((bLine, idx) => (
                <p key={idx}>{renderInline(bLine, vaultPath, onOpenWikilink, onSelectTag)}</p>
              ))}
            </div>
          )}
        </div>,
      );
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], vaultPath, onOpenWikilink, onSelectTag);
      const key = `h-${i}`;
      if (level === 1) blocks.push(<h1 key={key}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={key}>{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={key}>{content}</h3>);
      else blocks.push(<h4 key={key}>{content}</h4>);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${i}`} />);
      i += 1;
      continue;
    }

    // Checkbox item
    const task = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      const checked = task[2].toLowerCase() === "x";
      const myIndex = checkboxCounter++;
      blocks.push(
        <label key={`task-${i}`} className={`obsidian-task-item${checked ? " is-done" : ""}`}>
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onChangeMarkdown(toggleCheckboxAtIndex(markdown, myIndex))}
          />
          <span>{renderInline(task[3], vaultPath, onOpenWikilink, onSelectTag)}</span>
        </label>,
      );
      i += 1;
      continue;
    }

    // Bullet item
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      blocks.push(
        <div key={`li-${i}`} className="obsidian-bullet-item">
          <span className="obsidian-bullet-dot">•</span>
          <span>{renderInline(bullet[2], vaultPath, onOpenWikilink, onSelectTag)}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={`bq-${i}`} className="obsidian-quote">
          {quoteLines.map((ql, idx) => (
            <p key={idx}>{renderInline(ql, vaultPath, onOpenWikilink, onSelectTag)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Empty line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Paragraph
    blocks.push(
      <p key={`p-${i}`} className="obsidian-paragraph">
        {renderInline(line, vaultPath, onOpenWikilink, onSelectTag)}
      </p>,
    );
    i += 1;
  }

  return (
    <div className="obsidian-preview-rich">
      {blocks.length > 0 ? blocks : <p className="obsidian-empty-note">{t("Пустая заметка")}</p>}
    </div>
  );
}
