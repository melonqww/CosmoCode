import { useLayoutEffect, useRef, type RefObject } from "react";
import "./SkillComposerHighlight.css";

export type SkillTextRange = { id: string; start: number; end: number; command?: string };
type HighlightSpan = { kind: "skill" | "url"; key: string; start: number; end: number };

const URL_PATTERN = /https?:\/\/[^\s<>()[\]{}"']+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

export function findUrlRanges(text: string): { start: number; end: number; url: string }[] {
  const results: { start: number; end: number; url: string }[] = [];
  if (!text || (!text.includes("http://") && !text.includes("https://"))) return results;
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(text)) !== null) {
    const raw = match[0];
    const trimmed = raw.replace(TRAILING_PUNCTUATION, "");
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      results.push({
        start: match.index,
        end: match.index + trimmed.length,
        url: parsed.href,
      });
    } catch {
      /* Ignore malformed URLs. */
    }
  }
  return results;
}

export function findUrlAtOffset(text: string, offset: number): string | null {
  if (offset < 0 || offset > text.length) return null;
  for (const range of findUrlRanges(text)) {
    if (offset >= range.start && offset <= range.end) {
      return range.url;
    }
  }
  return null;
}

export function SkillCommandText({
  text,
  ranges,
  includeUrls = false,
}: {
  text: string;
  ranges: SkillTextRange[];
  includeUrls?: boolean;
}) {
  const spans: HighlightSpan[] = [];
  for (const range of ranges) {
    if (range.start < 0 || range.end > text.length || range.end <= range.start) continue;
    spans.push({ kind: "skill", key: `skill-${range.id}-${range.start}`, start: range.start, end: range.end });
  }
  if (includeUrls) {
    for (const urlRange of findUrlRanges(text)) {
      const overlaps = spans.some((span) => urlRange.start < span.end && urlRange.end > span.start);
      if (!overlaps) {
        spans.push({
          kind: "url",
          key: `url-${urlRange.start}`,
          start: urlRange.start,
          end: urlRange.end,
        });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start);

  let cursor = 0;
  const content = [];
  for (const span of spans) {
    if (span.start < cursor || span.end > text.length) continue;
    content.push(text.slice(cursor, span.start));
    content.push(
      <span
        className={span.kind === "url" ? "composer-url-link" : "composer-skill-command"}
        key={span.key}
      >
        {text.slice(span.start, span.end)}
      </span>,
    );
    cursor = span.end;
  }
  content.push(text.slice(cursor));
  return <>{content}</>;
}

function sync(input: HTMLTextAreaElement | null, layer: HTMLDivElement | null) {
  if (!input || !layer) return;
  layer.style.width = `${input.clientWidth}px`;
  const content = layer.firstElementChild as HTMLElement | null;
  if (content) content.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
}

export function SkillComposerHighlight({
  text,
  ranges,
  input,
  highlightUrls = false,
}: {
  text: string;
  ranges: SkillTextRange[];
  input: RefObject<HTMLTextAreaElement | null>;
  highlightUrls?: boolean;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const urlRanges = highlightUrls ? findUrlRanges(text) : [];
  const active = ranges.length > 0 || urlRanges.length > 0;
  useLayoutEffect(() => {
    sync(input.current, layer.current);
  }, [text, active, input]);
  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea || !active) return;
    const update = () => sync(textarea, layer.current);
    const observer = new ResizeObserver(update);
    observer.observe(textarea);
    textarea.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      textarea.removeEventListener("scroll", update);
    };
  }, [input, active]);
  if (!active) return null;
  return (
    <div ref={layer} className="skill-composer-highlight" aria-hidden="true">
      <div>
        <SkillCommandText text={text} ranges={ranges} includeUrls={highlightUrls} />
        {text.endsWith("\n") ? "\u200b" : ""}
      </div>
    </div>
  );
}
