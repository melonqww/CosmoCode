import {
  validMathRange,
  validMathParameterName,
  mathBlocksInstruction,
  chemistryInstruction,
  type MathPlotBlock,
  type FormulaBlock,
  type MathSolutionBlock,
} from "./mathBlocks";
export type VisualCell = string | number | boolean | null;
export type VisualTable = { type: "table"; title?: string; columns: string[]; rows: VisualCell[][] };
export type VisualChart = {
  type: "chart";
  title?: string;
  style: "bar" | "line" | "donut" | "pie";
  labelsGenerated?: boolean;
  labels: string[];
  series: { name: string; values: number[] }[];
  unit?: string;
};
export type VisualCards = {
  type: "cards";
  title?: string;
  items: { label: string; value: string | number; detail?: string }[];
};
export type VisualTasks = { type: "tasks"; title?: string; items: { text: string; done?: boolean }[] };
export type VisualBlock =
  VisualTable | VisualChart | VisualCards | VisualTasks | MathPlotBlock | FormulaBlock | MathSolutionBlock;
const text = (value: unknown, max = 500): value is string => typeof value === "string" && value.length <= max;
const scalar = (value: unknown): value is VisualCell =>
  value === null ||
  typeof value === "boolean" ||
  text(value, 2000) ||
  (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e12);
export function parseVisualBlock(source: string): VisualBlock | null {
  if (source.length > 100000) return null;
  try {
    const value = JSON.parse(source);
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      (value.title !== undefined && !text(value.title, 160))
    )
      return null;
    if (value.type === "formula") {
      if (
        !text(value.latex, 10000) ||
        !value.latex.trim() ||
        (value.description !== undefined && !text(value.description, 2000))
      )
        return null;
      return { type: "formula", title: value.title, latex: value.latex, description: value.description };
    }
    if (value.type === "solution") {
      if (
        !Array.isArray(value.steps) ||
        !value.steps.length ||
        value.steps.length > 24 ||
        !value.steps.every(
          (step: any) =>
            step && text(step.text, 2000) && (step.latex === undefined || text(step.latex, 4000)),
        ) ||
        (value.result !== undefined && !text(value.result, 4000))
      )
        return null;
      return {
        type: "solution",
        title: value.title,
        steps: value.steps.map((step: any) => ({ text: step.text, latex: step.latex })),
        result: value.result,
      };
    }
    if (value.type === "math_plot") {
      const range = value.xRange ?? [-10, 10],
        parameters = value.parameters ?? [];
      if (
        !validMathRange(range) ||
        (value.yRange !== undefined && !validMathRange(value.yRange)) ||
        !Array.isArray(value.functions) ||
        !value.functions.length ||
        value.functions.length > 4 ||
        !value.functions.every(
          (fn: any) =>
            fn &&
            text(fn.expression, 300) &&
            fn.expression.trim() &&
            (fn.label === undefined || text(fn.label, 160)),
        ) ||
        !Array.isArray(parameters) ||
        parameters.length > 6
      )
        return null;
      if (
        !parameters.every(
          (p: any) =>
            p &&
            validMathParameterName(p.name) &&
            validMathRange([p.min, p.max]) &&
            typeof p.value === "number" &&
            Number.isFinite(p.value) &&
            p.value >= p.min &&
            p.value <= p.max &&
            (p.step === undefined ||
              (typeof p.step === "number" &&
                Number.isFinite(p.step) &&
                p.step > 0 &&
                p.step <= p.max - p.min)),
        ) ||
        new Set(parameters.map((p: any) => p.name)).size !== parameters.length
      )
        return null;
      return {
        type: "math_plot",
        title: value.title,
        functions: value.functions.map((fn: any) => ({ expression: fn.expression, label: fn.label })),
        xRange: range,
        yRange: value.yRange,
        parameters: parameters.map((p: any) => ({
          name: p.name,
          value: p.value,
          min: p.min,
          max: p.max,
          step: p.step,
        })),
      };
    }
    if (value.type === "table") {
      if (
        !Array.isArray(value.columns) ||
        !value.columns.length ||
        value.columns.length > 12 ||
        !value.columns.every((c: unknown) => text(c, 160)) ||
        !Array.isArray(value.rows) ||
        value.rows.length > 200 ||
        !value.rows.every(
          (r: unknown) => Array.isArray(r) && r.length === value.columns.length && r.every(scalar),
        )
      )
        return null;
      return { type: "table", title: value.title, columns: value.columns, rows: value.rows };
    }
    if (value.type === "chart") {
      const circular = ["donut", "pie"].includes(value.style);
      if (value.labels === undefined && Array.isArray(value.series?.[0]?.values)) {
        value.labels = value.series[0].values.map((_item: unknown, index: number) => String(index + 1));
        value.labelsGenerated = true;
      }
      if (
        !["bar", "line", "donut", "pie"].includes(value.style) ||
        !Array.isArray(value.labels) ||
        !value.labels.length ||
        value.labels.length > 60 ||
        !value.labels.every((c: unknown) => text(c, 120)) ||
        !Array.isArray(value.series) ||
        !value.series.length ||
        value.series.length > 5 ||
        !value.series.every(
          (s: any) =>
            s &&
            text(s.name, 120) &&
            Array.isArray(s.values) &&
            s.values.length === value.labels.length &&
            s.values.every(
              (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e12,
            ),
        ) ||
        (value.unit !== undefined && !text(value.unit, 40))
      )
        return null;
      if (
        circular &&
        (value.series.length !== 1 ||
          value.series[0].values.some((n: number) => n < 0) ||
          !value.series[0].values.some((n: number) => n > 0))
      )
        return null;
      return {
        type: "chart",
        title: value.title,
        style: value.style,
        labels: value.labels,
        series: value.series,
        unit: value.unit,
        labelsGenerated: value.labelsGenerated === true || undefined,
      };
    }
    if (value.type === "cards") {
      if (
        !Array.isArray(value.items) ||
        !value.items.length ||
        value.items.length > 12 ||
        !value.items.every(
          (i: any) =>
            i &&
            text(i.label, 160) &&
            (text(i.value, 240) || (typeof i.value === "number" && Number.isFinite(i.value))) &&
            (i.detail === undefined || text(i.detail, 600)),
        )
      )
        return null;
      return {
        type: "cards",
        title: value.title,
        items: value.items.map((i: any) => ({ label: i.label, value: i.value, detail: i.detail })),
      };
    }
    if (value.type === "tasks") {
      if (
        !Array.isArray(value.items) ||
        !value.items.length ||
        value.items.length > 40 ||
        !value.items.every(
          (i: any) => i && text(i.text, 600) && (i.done === undefined || typeof i.done === "boolean"),
        )
      )
        return null;
      return {
        type: "tasks",
        title: value.title,
        items: value.items.map((i: any) => ({ text: i.text, done: i.done })),
      };
    }
  } catch {
    /* Incomplete streamed blocks and invalid data remain ordinary code. */
  }
  return null;
}
export function visualFingerprint(value: unknown) {
  const source = JSON.stringify(value);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}
export const visualBlocksInstruction =
  [
    "Display-ready blocks: when the user requests cards, a chart, a table or a checklist, output the corresponding visual block inside the answer. These are content displays, not executable JavaScript or agent execution plans. 'JavaScript flashcards' means cards ABOUT JavaScript, not JavaScript source code. Do not claim that these blocks cannot be created. When the user explicitly requests create_visual and that tool is available, use it: the application renders its result automatically. Otherwise these blocks can be written directly without tools.",
    "Use a fenced code block labeled cosmocode containing only valid JSON matching one schema below. Do not output HTML, CSS, JS functions, variable declarations or instructions for the user to run code. The application displays the JSON as an interactive block, not as source code. For an ordinary request for a checklist, use type:tasks; never use update_plan or mark learning tasks completed unless the user supplied their status.",
    'Valid examples: {"type":"table","title":"Comparison","columns":["Name","Value"],"rows":[["A",12],["B",18]]}; {"type":"chart","style":"bar","title":"Comparison","labels":["A","B"],"series":[{"name":"Value","values":[12,18]}]}; {"type":"cards","title":"Topics","items":[{"label":"JavaScript","value":"Async","detail":"Promises and async/await"}]}; {"type":"tasks","title":"Study tasks","items":[{"text":"Learn the basics","done":false}]}.',
    "Chart style is bar, line, donut or pie. Always include labels: one category name per value; series.name is not a category label. For pie/donut use exactly one nonnegative series. Preserve actual supplied values and report their total; do not invent missing percentages. Data must be real, supplied by the user, or explicitly labeled illustrative. Never invent popularity or benchmark numbers as facts. If actual data is missing, explain that and ask for it; use labeled example data only when appropriate. cite actual sources outside blocks. No need for a chart library or another model.",
    "Limits: tables <=200 rows and 12 columns; charts <=60 labels and 5 series; pie/donut exactly 1 nonnegative series with positive total; cards <=12; tasks <=40. Use ordinary text for simple answers. Do not put the cosmocode fence inside another code fence.",
  ].join("\n") +
  "\n" +
  mathBlocksInstruction +
  "\n" +
  chemistryInstruction;

function visualPlainText(block: VisualBlock) {
  const title = block.title ? block.title + "\n\n" : "";
  if (block.type === "formula")
    return title + "$\n" + block.latex + "\n$" + (block.description ? "\n\n" + block.description : "");
  if (block.type === "solution")
    return (
      title +
      block.steps
        .map(
          (step, index) => index + 1 + ". " + step.text + (step.latex ? "\n\n$\n" + step.latex + "\n$" : ""),
        )
        .join("\n\n") +
      (block.result ? "\n\n$\n" + block.result + "\n$" : "")
    );
  if (block.type === "math_plot")
    return (
      title +
      block.functions.map((fn) => (fn.label ? fn.label + ": " : "") + "y = " + fn.expression).join("\n") +
      "\nx ∈ [" +
      block.xRange.join(", ") +
      "]"
    );
  if (block.type === "cards")
    return (
      title +
      block.items
        .map((item) => item.label + ": " + item.value + (item.detail ? "\n" + item.detail : ""))
        .join("\n\n")
    );
  if (block.type === "tasks")
    return title + block.items.map((item) => "- [" + (item.done ? "x" : " ") + "] " + item.text).join("\n");
  const columns = block.type === "table" ? block.columns : ["", ...block.series.map((series) => series.name)];
  const rows: VisualCell[][] =
    block.type === "table"
      ? block.rows
      : block.labels.map((label, index) => [label, ...block.series.map((series) => series.values[index])]);
  const value = (cell: VisualCell) =>
    String(cell ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\r?\n/g, " ");
  return (
    title +
    [
      columns.map(value).join(" | "),
      columns.map(() => "---").join(" | "),
      ...rows.map((row) => row.map(value).join(" | ")),
    ]
      .map((row) => "| " + row + " |")
      .join("\n")
  );
}
export function readableVisualAnswer(text: string) {
  const pattern = new RegExp(
    "\\x60{3}(cosmocode|jsonc?|javascript|js)?[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n\\x60{3}",
    "gi",
  );
  return text.replace(pattern, (original, language: string | undefined, source: string) => {
    const block = parseVisualCode(source, language ?? "");
    return block ? visualPlainText(block) : original;
  });
}

export function parseVisualCode(source: string, language: string): VisualBlock | null {
  // A language label is a hint only. Recognize the exact bounded data schema, never execute code.
  if (!["cosmocode", "json", "jsonc", "javascript", "js", ""].includes(language.toLowerCase())) return null;
  return parseVisualBlock(source);
}
export function looksLikeVisualCode(source: string, language: string) {
  return (
    ["cosmocode", "json", "jsonc", "javascript", "js", ""].includes(language.toLowerCase()) &&
    /^\s*\{[\s\S]{0,2000}?"type"\s*:\s*"(?:table|chart|cards|tasks|math_plot|formula|solution)"/.test(source)
  );
}
export function isVisualOnlyRequest(query: string) {
  const wantsBlock =
    /формул|парабол|реши\s+(?:уравнен|неравен|математ)|карточк|график|диаграмм|таблиц|спис(?:ок|ки|ка|ке|ком)\s+(?:задач|дел)|чек.?лист|\b(?:cards?|charts?|graphs?|tables?|checklists?|todo\s*lists?|task\s*lists?)\b/iu.test(
      query,
    );
  const execution =
    /реализуй|реализовать|выполни|выполнить|работай\s+по|приступи|запусти|исправь|отредактируй|измени\s+(?:файл|код|проект)|создай\s+(?:файл|проект)|\b(?:implement|execute|run|fix|debug|modify\s+(?:files?|code)|work\s+through)\b/iu.test(
      query,
    );
  return wantsBlock && !execution;
}
