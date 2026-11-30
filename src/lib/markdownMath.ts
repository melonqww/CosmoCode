import { normalizeLatex } from "./latexFormatting";
export function normalizeMathMarkdown(text: string) {
  const protectedParts = new RegExp(
    "(\\x60{3}[\\s\\S]*?(?:\\x60{3}|$)|~{3}[\\s\\S]*?(?:~{3}|$)|\\x60+[^\\x60]*\\x60+)",
    "g",
  );
  return text
    .split(protectedParts)
    .map((part, index) => {
      if (index % 2) return part;
      const converted = part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_all, latex: string) => "\n$$\n" + latex + "\n$$\n")
        .replace(/\\\(([\s\S]*?)\\\)/g, (_all, latex: string) => "$" + latex + "$");
      return converted
        .split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g)
        .map((chunk, id) => {
          if (id % 2)
            return chunk.startsWith("$$")
              ? "\n$$\n" + normalizeLatex(chunk.slice(2, -2)) + "\n$$\n"
              : "$" + normalizeLatex(chunk.slice(1, -1)) + "$";
          return wrapBareChemistry(chunk);
        })
        .join("");
    })
    .join("");
}
// Only complete commands are wrapped. Nested isotope/charge braces remain intact.
function wrapBareChemistry(source: string): string {
  let result = "",
    position = 0;
  const pattern = /\\+(ce|pu)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    let level = 1,
      end = pattern.lastIndex;
    for (; end < source.length && level; end++) {
      if (source[end] === "\\") {
        end++;
        continue;
      }
      if (source[end] === "{") level++;
      else if (source[end] === "}") level--;
    }
    if (level) break;
    result +=
      source.slice(position, match.index) + "$" + normalizeLatex(source.slice(match.index, end)) + "$";
    position = end;
    pattern.lastIndex = end;
  }
  return result + source.slice(position);
}
