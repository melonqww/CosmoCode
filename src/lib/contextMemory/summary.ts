const sections = [
  "requirements",
  "decisions",
  "facts",
  "artifacts",
  "pending_tasks",
  "open_questions",
  "uncertainties",
] as const;

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const inner = fenced[1].trim();
    if (inner.startsWith("{") && inner.endsWith("}")) return inner;
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function validateSummary(text: string): string {
  const value: unknown = JSON.parse(extractJsonObject(text));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Сводка должна быть объектом JSON");
  const data = value as Record<string, unknown>;
  if (typeof data.goal !== "string" || !data.goal.trim()) throw new Error("В сводке отсутствует цель");
  for (const key of sections) {
    if (data[key] === undefined) {
      data[key] = [];
      continue;
    }
    if (!Array.isArray(data[key]) || !(data[key] as unknown[]).every((item) => typeof item === "string")) {
      throw new Error("Некорректный раздел сводки: " + key);
    }
  }
  // Preserve every distinct statement; exact repetitions carry no extra provenance.
  return JSON.stringify({
    goal: data.goal.trim(),
    ...Object.fromEntries(
      sections.map((key) => [
        key,
        [...new Set((data[key] as string[]).map((value) => value.trim()).filter(Boolean))],
      ]),
    ),
  });
}

export function buildDeterministicSummary(options: {
  previousSummary: string;
  sourceGroup: { id: string; role: string; text: string; attachments?: { name: string; type: string }[] }[];
  activeEntries: { kind: string; quote: string }[];
  maxChars: number;
}): string {
  const base: Record<string, string | string[]> = {
    goal: "",
    requirements: [],
    decisions: [],
    facts: [],
    artifacts: [],
    pending_tasks: [],
    open_questions: [],
    uncertainties: [],
  };
  if (options.previousSummary) {
    try {
      const parsed = JSON.parse(validateSummary(options.previousSummary)) as Record<string, string | string[]>;
      base.goal = typeof parsed.goal === "string" ? parsed.goal : "";
      for (const key of sections) {
        if (Array.isArray(parsed[key])) base[key] = [...(parsed[key] as string[])];
      }
    } catch {
      /* Ignore malformed previous summary and rebuild from scratch. */
    }
  }

  for (const entry of options.activeEntries) {
    const quote = entry.quote.trim().slice(0, 240);
    if (!quote) continue;
    if (entry.kind === "goal" && !base.goal) base.goal = quote;
    else if (entry.kind === "requirement" || entry.kind === "constraint") {
      (base.requirements as string[]).push(quote);
    } else if (entry.kind === "decision") {
      (base.decisions as string[]).push(quote);
    }
  }

  for (const record of options.sourceGroup) {
    const clean = record.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const snippet = clean.slice(0, 220);
    if (record.role === "user") {
      if (!base.goal) base.goal = snippet;
      (base.facts as string[]).push(`User stated: ${snippet}`);
    } else {
      (base.facts as string[]).push(`Assistant replied: ${snippet}`);
    }
    for (const att of record.attachments ?? []) {
      (base.artifacts as string[]).push(`${att.name} (${att.type})`);
    }
    const pathMatches = record.text.match(/(?:[A-Za-z]:\\|\/)?[\w.-]+(?:[\\/][\w.-]+)+\.[a-zA-Z0-9]{1,8}/g);
    if (pathMatches) {
      for (const p of pathMatches.slice(0, 6)) {
        (base.artifacts as string[]).push(p);
      }
    }
  }

  if (!base.goal) {
    base.goal = "Continue the current conversation while preserving key context.";
  }

  // Deduplicate and bound total size to stay well within summary budget.
  for (const key of sections) {
    const unique = [...new Set((base[key] as string[]).map((item) => item.trim()).filter(Boolean))];
    base[key] = unique.slice(-16);
  }
  let serialized = validateSummary(JSON.stringify(base));
  while (serialized.length > options.maxChars && (base.facts as string[]).length > 2) {
    (base.facts as string[]).shift();
    serialized = validateSummary(JSON.stringify(base));
  }
  return serialized;
}

/** Preserve known anchors verbatim; this does not certify semantic coverage of the rest of history. */
export function preserveSummaryAnchors(summary: string, goal: string | undefined, constraints: string[]): string {
  const parsed = JSON.parse(validateSummary(summary));
  if (goal?.trim()) parsed.goal = goal.trim();
  parsed.requirements = [...new Set([...(parsed.requirements ?? []), ...constraints.filter(Boolean)])];
  return validateSummary(JSON.stringify(parsed));
}

