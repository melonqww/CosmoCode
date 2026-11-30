export type ObsidianProperty = {
  key: string;
  value: string | string[];
};

export function parseFrontmatter(markdown: string): {
  properties: ObsidianProperty[];
  body: string;
  hasFrontmatter: boolean;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { properties: [], body: markdown, hasFrontmatter: false };
  }
  const yamlBlock = match[1];
  const body = markdown.slice(match[0].length);
  const properties: ObsidianProperty[] = [];
  const lines = yamlBlock.split(/\r?\n/);
  let currentListKey: string | null = null;
  let currentList: string[] = [];

  const flushList = () => {
    if (currentListKey) {
      properties.push({ key: currentListKey, value: currentList });
      currentListKey = null;
      currentList = [];
    }
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const listItem = line.match(/^\s*-\s+(.*)$/);
    if (listItem && currentListKey) {
      currentList.push(listItem[1].trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    flushList();
    const kv = line.match(/^([A-Za-zА-Яа-яЁё0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const rawVal = kv[2].trim();
    if (!rawVal) {
      currentListKey = key;
      currentList = [];
    } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      const inner = rawVal.slice(1, -1).trim();
      const items = inner
        ? inner.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
        : [];
      properties.push({ key, value: items });
    } else {
      properties.push({ key, value: rawVal.replace(/^["']|["']$/g, "") });
    }
  }
  flushList();
  return { properties, body, hasFrontmatter: true };
}

export function serializeFrontmatter(properties: ObsidianProperty[], body: string): string {
  const clean = properties.filter((p) => p.key.trim().length > 0);
  if (!clean.length) return body;
  const lines: string[] = ["---"];
  for (const prop of clean) {
    const key = prop.key.trim();
    if (Array.isArray(prop.value)) {
      if (prop.value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of prop.value) {
          if (item.trim()) lines.push(`  - ${item.trim()}`);
        }
      }
    } else {
      const val = prop.value.trim();
      const needsQuotes = /[:#{}[\],&*?|<>=!%@`]/.test(val);
      lines.push(`${key}: ${needsQuotes ? JSON.stringify(val) : val}`);
    }
  }
  lines.push("---");
  const normalizedBody = body.startsWith("\n") ? body : `\n${body}`;
  return `${lines.join("\n")}${normalizedBody}`;
}

export function detectWikilinkQuery(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const openIdx = before.lastIndexOf("[[");
  if (openIdx === -1) return null;
  const segment = before.slice(openIdx + 2);
  if (segment.includes("]]") || segment.includes("\n")) return null;
  return { start: openIdx, query: segment };
}

export function toggleCheckboxAtIndex(markdown: string, checkboxIndex: number): string {
  let seen = 0;
  const lines = markdown.split(/\r?\n/);
  const updated = lines.map((line) => {
    const match = line.match(/^(\s*[-*+]\s+\[)([ xX])(\]\s.*)$/);
    if (!match) return line;
    if (seen === checkboxIndex) {
      seen += 1;
      const nextMark = match[2].toLowerCase() === "x" ? " " : "x";
      return `${match[1]}${nextMark}${match[3]}`;
    }
    seen += 1;
    return line;
  });
  return updated.join("\n");
}

export function applyMarkdownWrap(
  text: string,
  start: number,
  end: number,
  prefix: string,
  suffix = prefix,
  placeholder = "",
): { nextText: string; nextStart: number; nextEnd: number } {
  const selected = text.slice(start, end) || placeholder;
  const nextText = text.slice(0, start) + prefix + selected + suffix + text.slice(end);
  const nextStart = start + prefix.length;
  const nextEnd = nextStart + selected.length;
  return { nextText, nextStart, nextEnd };
}
