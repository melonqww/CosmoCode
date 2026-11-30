export function stripMathDelimiters(value: string) {
  let source = value.trim();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (source.startsWith("$$") && source.endsWith("$$") && source.length >= 4)
      source = source.slice(2, -2).trim();
    else if (source.startsWith("$") && source.endsWith("$") && source.length >= 2)
      source = source.slice(1, -1).trim();
    else if (
      (source.startsWith("\\(") && source.endsWith("\\)")) ||
      (source.startsWith("\\[") && source.endsWith("\\]"))
    )
      source = source.slice(2, -2).trim();
    else break;
  }
  return source;
}
export function normalizeLatex(value: string): string {
  return fractions(
    stripMathDelimiters(value).replace(/\\+(ce|pu)(?=\s*\{)/g, (_match, command: string) => "\\" + command),
    0,
  ).replace(/\\frac(?=\s*\{)/g, "\\dfrac");
}
function fractions(source: string, depth: number): string {
  if (depth > 24 || source.length > 12000) return source;
  const units: { value: string; atom: boolean }[] = [];
  let position = 0;
  function group(start: number, opaque = false): { value: string; end: number } {
    const opening = source[start],
      closing = opening === "{" ? "}" : opening === "(" ? ")" : "]";
    let level = 1,
      index = start + 1;
    for (; index < source.length; index++) {
      if (source[index] === "\\") {
        index++;
        continue;
      }
      if (source[index] === opening) level++;
      else if (source[index] === closing && !--level) break;
    }
    if (level) return { value: source.slice(start), end: source.length };
    return {
      value:
        opening +
        (opaque ? source.slice(start + 1, index) : fractions(source.slice(start + 1, index), depth + 1)) +
        closing,
      end: index + 1,
    };
  }
  while (position < source.length) {
    const start = position,
      character = source[position];
    let atom = true;
    if (character === "{" || character === "(") {
      const part = group(position);
      position = part.end;
      units.push({ value: part.value, atom: true });
      continue;
    }
    if (character === "\\") {
      const command = source.slice(position).match(/^\\[a-zA-Z]+/)?.[0];
      if (!command) {
        units.push({ value: source.slice(position, position + 2), atom: false });
        position += 2;
        continue;
      }
      position += command.length;
      let value = command;
      const count = /^\\(?:frac|dfrac|tfrac|binom)$/.test(command)
        ? 2
        : /^\\(?:sqrt|text|mathrm|mathbf|operatorname|begin|end|ce|pu)$/.test(command)
          ? 1
          : 0;
      for (let i = 0; i < count; i++) {
        const gap = source.slice(position).match(/^\s*/)?.[0] ?? "";
        const next = position + gap.length;
        if (source[next] !== "{") break;
        const part = group(next, /^\\(?:ce|pu|text|operatorname)$/.test(command));
        value += gap + part.value;
        position = part.end;
      }
      if (/^\\(?:sin|cos|tan|ln|log|exp)$/.test(command) && source[position] === "(") {
        const part = group(position);
        value += part.value;
        position = part.end;
      }
      atom = !/^\\(?:begin|end|to|rightarrow|Rightarrow|cdot|times|pm|quad|qquad|left|right)$/.test(command);
      units.push({ value, atom });
      continue;
    }
    if (character === "^" || character === "_" || character === "'") {
      const last = units[units.length - 1];
      if (last?.atom) {
        let suffix = character;
        position++;
        if (character !== "'") {
          if (source[position] === "{") {
            const part = group(position);
            suffix += part.value;
            position = part.end;
          } else if (position < source.length) {
            suffix += source[position++];
          }
        }
        last.value += suffix;
        continue;
      }
    }
    const number = source.slice(position).match(/^(?:\d+(?:\.\d*)?|\.\d+)/)?.[0];
    if (number) position += number.length;
    else position++;
    atom = !!number || /^[\p{L}]$/u.test(character);
    units.push({ value: source.slice(start, position), atom });
  }
  for (let index = 0; index < units.length; index++) {
    if (units[index].value !== "/") continue;
    let left = index - 1,
      right = index + 1;
    while (left >= 0 && /^\s+$/.test(units[left].value)) left--;
    while (right < units.length && /^\s+$/.test(units[right].value)) right++;
    const negative = units[right]?.value === "-" || units[right]?.value === "+";
    let numeratorIndex = left,
      denominatorIndex = right + (negative ? 1 : 0);
    while (denominatorIndex < units.length && /^\s+$/.test(units[denominatorIndex].value)) denominatorIndex++;
    if (!units[left]?.atom || !units[denominatorIndex]?.atom) continue;
    while (numeratorIndex > 0 && units[numeratorIndex - 1].atom) numeratorIndex--;
    let end = denominatorIndex;
    while (end + 1 < units.length && units[end + 1].atom) end++;
    const numerator = units
      .slice(numeratorIndex, left + 1)
      .map((unit) => unit.value)
      .join("");
    const denominator =
      (negative ? units[right].value : "") +
      units
        .slice(denominatorIndex, end + 1)
        .map((unit) => unit.value)
        .join("");
    units.splice(numeratorIndex, end - numeratorIndex + 1, {
      value: "\\frac{" + numerator + "}{" + denominator + "}",
      atom: true,
    });
    index = numeratorIndex;
  }
  return units.map((unit) => unit.value).join("");
}
