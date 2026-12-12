import type { TaskIntent } from "./activeTask";
import type { ModelCapabilityTier } from "./taskTools";

export type TaskCompletionSignals = {
  tier?: ModelCapabilityTier;
  unresolvedErrors?: ReadonlySet<string>;
};

function hasHonestBlocker(text: string): boolean {
  return /не\s+(?:могу|удалось|получилось)|недостаточно\s+(?:данных|информации|прав)|нет\s+(?:доступа|разрешения|инструмента)|требуется\s+(?:разрешение|доступ)|ошибк|сбой|cannot|can't|could not|unable to|blocked|permission denied|error|failed|need (?:your|more) (?:input|permission|information)/iu.test(
    text,
  );
}

/**
 * Conservative completion check combining language-independent structural signals
 * (unresolved tool errors and user-requested artifacts) with an optional
 * RU/EN promise fallback for smaller local models.
 */
export function taskCompletionConcern(
  intent: TaskIntent | undefined,
  answer: string,
  verified: ReadonlySet<string>,
  signals?: TaskCompletionSignals,
): string {
  const text = answer
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/^\s*>.*$/gm, "")
    .trim();

  // Loading capabilities is not a requested side effect. In particular,
  // enabling create/edit tools together must not require executing both.

  // OpenClaw-style Settled-Tool Recovery: unresolved tool errors must be either
  // fixed or explicitly reported rather than silently claiming success.
  if (signals?.unresolvedErrors?.size && !hasHonestBlocker(text)) {
    return (
      "Unresolved tool errors occurred during this turn (" +
      [...signals.unresolvedErrors].join(", ") +
      ") and were neither fixed nor reported in the final answer."
    );
  }

  if (intent?.turn?.mode !== "work" || intent.task?.status !== "open") return "";

  // An honest blocker must never become a request to retry a refused action.
  if (
    /не\s+(?:могу|удалось|получилось)|недостаточно\s+(?:данных|информации|прав)|нет\s+(?:доступа|разрешения|инструмента)|требуется\s+(?:разрешение|доступ)|cannot|can't|could not|unable to|blocked|permission denied|need (?:your|more) (?:input|permission|information)/iu.test(
      text,
    )
  )
    return "";
  if (!answer.trim()) return "The answer is empty; no result or blocker was reported.";

  // Textual RU/EN promise heuristics are only a fallback for smaller local models;
  // strong API models rely on the structural signals above to avoid false positives.
  if (signals?.tier !== "api") {
    if (
      /(?:^|[.!?\n]\s*)(?:теперь\s+|сейчас\s+|далее\s+|я\s+|тогда\s+)*(?:создам|сохраню|сделаю|выполню|приступлю|начну|проверю|обновлю|исправлю|подготовлю)|(?:^|[.!?\n]\s*)(?:i(?:'ll| will)|now i(?:'ll| will)|let me|i am going to)\s+(?:create|save|write|implement|fix|update|run|check|start)|готов(?:лю|а?\s+(?:создать|приступить|сохранить))|(?:напишите|напиши|введите|type|send)\s+.{0,40}\/(?:create-skill|create_skill)/iu.test(
        text,
      )
    )
      return "The final answer promises or delegates the next action instead of reporting its result.";
  }

  const task = intent.task;
  const effects = new Set([...verified, ...task.results.map((result) => result.tool)]);
  const skill =
    /(?:создай|создать|создавать|сделай|create|build)\s+(?:(?:мне|новый|свой|личный|a|new|personal)\s+){0,3}(?:скилл|навык|skill)(?:\s|[,!?;:]|$)/iu.test(
      task.goal,
    );
  if (skill)
    return effects.has("create_skill")
      ? ""
      : "The requested personal skill has no verified create_skill result. A plan, SKILL.md text or slash command in the answer does not save a skill.";
  // Only explicit artifact requests need a save result; ordinary text answers do not.
  const goal = task.goal;
  if (/созда|сохран|запиш|напиш|create|save|write/iu.test(goal)) {
    const document = /\b(?:pdf|docx|pptx|xlsx|csv|tsv|excel|doc|word)\b|докс|документ|ворд|презентаци|presentation/iu.test(goal);
    const file = /файл|\bfile\b|\breadme\b|\.(?:md|txt|json|tsx?|py|rs)\b/iu.test(goal);
    const note = /личн.{0,20}замет|personal note/iu.test(goal);
    const expected = document
      ? ["create_document", "edit_document", "create_spreadsheet", "convert_document", "edit_spreadsheet"]
      : note
        ? ["create_personal_note"]
        : file
          ? ["write_file", "edit_file", "apply_patch", "run_command"]
          : [];
    if (expected.length && !expected.some((name) => effects.has(name)))
      return (
        "The requested saved artifact has no verified save result (" +
        expected.join(", ") +
        "). Text in the final answer is not a saved artifact."
      );
  }
  return "";
}

export const taskCompletionInstruction =
  "\nTask completion: before your final answer compare the original goal, user refinements and expectedResult with actual results. If permitted work remains, use tools now rather than promise to do it next turn or ask the user to repeat the same request. A plan or an updated checkbox is not an artifact. Do not repeat already verified actions. If blocked, state what is done, what remains and the concrete blocker. A final answer may itself be the result of a text-only request.";
export const taskContinuationInstruction =
  "\nFINAL RESULT CHECK: the preceding answer was only a draft and did not establish the requested result. Continue the SAME authorized task using the original goal, refinements, answers and tool facts. First inspect what already exists; execute only missing work, never restart or recreate verified artifacts. Use available tools, including request_tools when necessary. If essential information is missing, ask_user and wait_for_user; do not guess. Keep all permissions, refusals and safety constraints. Do not retry uncertain or refused effects. If unable to finish, explain the concrete blocker honestly. This is the only automatic continuation; at most six further work-tool calls are allowed within the original action budget. Review the plan after the work, then give a factual final answer.";
