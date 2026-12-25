import type { AgentEvent } from "./chatLifecycle";
import type { ExecutionPlan } from "./executionPlans";
import type { UserQuestion } from "./userQuestions";

export type TaskTurn = { sourceId: string; text: string; mode: "work" | "discussion" | "cancelled" };
export type ActiveTask = {
  sourceId: string;
  goal: string;
  status: "open" | "completed" | "cancelled";
  expectedResult: string;
  planIds: string[];
  updates: { sourceId: string; text: string }[];
  answers: { id: string; requestId: string; question: string; answer: string }[];
  results: { id: string; requestId: string; tool: string; resource?: string }[];
};
export type TaskIntent = { through: number; turn?: TaskTurn; task?: ActiveTask };

// These rules retain context, not grant tool permissions. Ambiguous follow-ups
// remain discussion; explicit new action requests replace the previous objective.
const discussion =
  /(?:^|\s)(?:почему|зачем|расскажи|объясни|скажи|обсудим|подумаем|как\s+(?:создать|сделать)|можно\s+ли|пока\s+(?:обсуждаем|думаем)|не\s+(?:делай|создавай|запускай)|ты\s+(?:создал|сделал)|why|explain|discuss|how to|did you|have you|don't|do not)(?:\s|[,.:!?]|$)/iu;
const cancel =
  /(?:отмени\s+(?:это|задачу|работу)|забудь\s+(?:это|задачу)|cancel\s+(?:the\s+)?task|forget\s+(?:this|the task))/iu;
const action =
  /(?:^|[\s,.:!?])(?:создай|создать|создавать|сделай|сделать|исправь|исправить|добавь|добавить|удали|перенеси|напиши|написать|реализуй|реализовать|проверь|найди|посмотри|сохрани|обнови|начинай|приступай|create|build|implement|fix|add|delete|remove|move|write|check|find|save|update|start)(?:\s|[,.:!?]|$)/iu;
const continuation =
  /^(?:(?:ну|так|да|давай|хорошо|отлично|ок|okay|ok|yes|well|then|please)[\s,.!:-]*)*(?:продолж[а-яё]*|дальше|приступ[а-яё]*|начин[а-яё]*|делай|создавай|создавать|continue|proceed|go ahead|do it|start|create it)(?:\s|[,.:!?]|$)/iu;
const refinement =
  /^(?:(?:ну|так|да|давай|и)[\s,.!:-]*)?(?:также|ещ[её]|только|но\s+|вместо|назови|название|команда|используй|сохрани\s+в|also|additionally|instead|call it|name it|use\s|save (?:it )?to\s)/iu;
const skillCreation = /(?:созда[\s\S]{0,80}(?:скилл|навык)|(?:create|build)[\s\S]{0,60}skill)/iu;
const readOnly =
  /(?:не\s+(?:меняй|изменяй|редактируй)|без\s+изменений|только\s+(?:посмотри|прочитай|проверь)|without changes|read.only|only\s+(?:read|check|discuss)|(?:continue|продолж[а-яё]*)\s+(?:обсужд[а-яё]*|разговор|discussion|discussing))/iu;
const explicitAction =
  /^(?:(?:ну|так|да|теперь|сейчас|давай|давайте|смотри|слушай|пожалуйста|но|а|только|ещ[её]|также|можешь|ты можешь|нужно|надо|мне нужно|нам нужно|прошу|хочу|now|please|also|but|only|can you|could you|need to|we need to|i want you to)\s*[,!:—-]?\s*)*(?:создай|создать|создавать|сделай|сделать|исправь|исправить|добавь|добавить|удали|перенеси|напиши|написать|реализуй|реализовать|проверь|найди|посмотри|сохрани|обнови|create|build|implement|fix|add|delete|remove|move|write|check|find|save|update)(?:\s|[,.:!?]|$)/iu;
export function classifyTaskTurn(text: string): TaskTurn["mode"] {
  if (cancel.test(text)) return "cancelled";
  // Global pause wins; a scoped prohibition ("не меняй логику") can accompany a separate action.
  if (
    /ничего\s+не\s+(?:делай|меняй|изменяй)|пока\s+(?:только\s+)?обсуждаем|без\s+изменений|without changes|do not change anything|don't change anything|read.only|only discuss|continue discussing/iu.test(
      text,
    )
  )
    return "discussion";
  const clauses = text
    .split(/(?:[.!?;\n]+|,\s*(?=(?:но|а|только|пожалуйста|затем|but|then|please|only)(?:\s|$)))/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const direct = clauses.some(
    (clause) => explicitAction.test(clause) && !/^только\s+(?:посмотри|прочитай|проверь)/iu.test(clause),
  );
  if (direct) return "work";
  return discussion.test(text) || readOnly.test(text)
    ? "discussion"
    : continuation.test(text) ||
        refinement.test(text) ||
        /^(?:да|давай|хорошо|ок|yes|okay|ok)[.!\s]*$/iu.test(text)
      ? "work"
      : "discussion";
}

function expectedResult(goal: string) {
  return skillCreation.test(goal)
    ? "Skill saved via create_skill and available in My Skills. Instruction text, a plan, or a promise to create a skill is not a saved skill. /create-skill is a guidance skill; call create_skill to persist it."
    : "Result obtained for the original request including clarifications. File changes and external actions are confirmed by their tool results; a promise or plan update does not confirm completion.";
}

export function collectTaskIntent(
  saved: TaskIntent | undefined,
  sources: { id: string; position: number; text: string; revisesMessageId?: string; supersededBy?: string }[],
): TaskIntent {
  let state: TaskIntent = saved ?? { through: -1 };
  for (const source of [...sources].sort((a, b) => a.position - b.position)) {
    const replaces = !!source.revisesMessageId && source.revisesMessageId === state.task?.sourceId;
    if (source.supersededBy) {
      if (source.id === state.task?.sourceId) state = { ...state, task: undefined };
      continue;
    }
    if (source.position <= state.through && !replaces) continue;
    const text = source.text.trim();
    state = { ...state, through: Math.max(state.through, source.position) };
    if (!text) continue;
    const previous = state.task?.status === "open" ? state.task : undefined;
    const mode = classifyTaskTurn(text);
    const follows =
      !!previous &&
      !replaces &&
      (continuation.test(text) ||
        refinement.test(text) ||
        /^(?:да|давай|хорошо|ок|yes|okay|ok)[.!\s]*$/iu.test(text));
    const newTask = mode === "work" && action.test(text) && !follows;
    const turn: TaskTurn = {
      sourceId: source.id,
      text,
      mode: newTask || follows ? mode : mode === "cancelled" ? mode : "discussion",
    };
    if (newTask)
      state = {
        ...state,
        turn,
        task: {
          sourceId: source.id,
          goal: text,
          status: "open",
          expectedResult: expectedResult(text),
          planIds: [],
          updates: [],
          answers: [],
          results: [],
        },
      };
    else if (mode === "cancelled")
      state = { ...state, turn, task: state.task ? { ...state.task, status: "cancelled" } : undefined };
    else
      state = {
        ...state,
        turn,
        task:
          previous && follows
            ? {
                ...previous,
                updates: [
                  ...previous.updates.filter((u) => u.sourceId !== source.id),
                  { sourceId: source.id, text },
                ],
              }
            : state.task,
      };
  }
  // Remove replaced refinements without mutating already persisted snapshots.
  const replaced = new Set(sources.filter((s) => s.supersededBy).map((s) => s.id));
  for (const source of sources) if (source.revisesMessageId) replaced.add(source.revisesMessageId);
  if (state.task && state.task.updates.some((u) => replaced.has(u.sourceId)))
    state = {
      ...state,
      task: { ...state.task, updates: state.task.updates.filter((u) => !replaced.has(u.sourceId)) },
    };
  return state;
}

export function rememberTaskAnswers(
  intent: TaskIntent | undefined,
  records: UserQuestion[],
): TaskIntent | undefined {
  if (!intent?.task || intent.task.status !== "open" || intent.turn?.mode !== "work") return intent;
  const answers = new Map(intent.task.answers.map((answer) => [answer.id, answer]));
  for (const q of records)
    if (q.status === "answered" && q.answer)
      answers.set(q.id, { id: q.id, requestId: q.requestId, question: q.question, answer: q.answer });
  return { ...intent, task: { ...intent.task, answers: [...answers.values()] } };
}

export function rememberTaskResult(
  intent: TaskIntent | undefined,
  event: AgentEvent,
  requestId: string,
): TaskIntent | undefined {
  if (
    !intent?.task ||
    intent.task.status !== "open" ||
    intent.turn?.mode !== "work" ||
    !event.id ||
    !event.toolName ||
    event.status !== "completed" ||
    event.actionState !== "verified" ||
    event.evidence?.status !== "verified"
  )
    return intent;
  // Progress, reasoning and proposals are never evidence of an actual artifact.
  if (
    ![
      "create_skill",
      "read_skill",
      "write_file",
      "edit_file",
      "create_document",
      "edit_document",
      "create_personal_note",
      "run_command",
    ].includes(event.toolName)
  )
    return intent;
  const result = {
    id: event.id,
    requestId,
    tool: event.toolName,
    resource: event.integration?.id ?? event.artifact?.id ?? event.filePath,
  };
  return {
    ...intent,
    task: { ...intent.task, results: [...intent.task.results.filter((r) => r.id !== event.id), result] },
  };
}

export function taskToolQuery(intent: TaskIntent | undefined, query: string) {
  return intent?.task?.status === "open" && intent.turn?.mode === "work"
    ? [...new Set([intent.task.goal, query])].join("\n")
    : query;
}

/** Retrieval is data selection only; a discussion must not revive an old task. */
export function taskRecallQuery(intent: TaskIntent | undefined, query: string) {
  if (intent?.task?.status !== "open" || intent.turn?.mode !== "work") return query;
  const task = intent.task;
  return [
    ...new Set([
      task.goal,
      query,
      ...task.updates
        .slice(-3)
        .reverse()
        .map((update) => update.text),
      ...task.answers
        .slice(-3)
        .reverse()
        .map((answer) => answer.answer),
    ]),
  ].join("\n");
}

const taskStateStart = "<cosmocode_task_state>",
  taskStateEnd = "</cosmocode_task_state>";
/** Remove only app-owned system snapshots, never user/tool text or saved history. */
export function withoutTaskSnapshot<T extends { role: string; content: string }>(messages: T[]): T[] {
  return messages.map((message) =>
    message.role !== "system"
      ? message
      : {
          ...message,
          content: message.content.replace(
            /\n\n<cosmocode_task_state>\n[\s\S]*?\n<\/cosmocode_task_state>/g,
            "",
          ),
        },
  );
}

export function rememberTaskPlan(intent: TaskIntent | undefined, planId: string): TaskIntent | undefined {
  if (
    !intent?.task ||
    intent.task.status !== "open" ||
    intent.turn?.mode !== "work" ||
    intent.task.planIds.includes(planId)
  )
    return intent;
  return { ...intent, task: { ...intent.task, planIds: [...intent.task.planIds, planId] } };
}

/**
 * Automatically settle an open task once a turn finishes cleanly without
 * pending clarifications, interruptions, or unfinished plan steps.
 */
export function completeActiveTask(
  intent: TaskIntent | undefined,
  plans: ExecutionPlan[] = [],
  hasPendingQuestions = false,
): TaskIntent | undefined {
  if (!intent?.task || intent.task.status !== "open" || intent.turn?.mode !== "work") return intent;
  if (hasPendingQuestions) return intent;
  const linkedPlans = plans.filter((plan) => intent.task!.planIds.includes(plan.id));
  const hasOpenSteps = linkedPlans.some(
    (plan) => !plan.completedAt && plan.steps.some((step) => step.status !== "completed"),
  );
  if (hasOpenSteps) return intent;
  return { ...intent, task: { ...intent.task, status: "completed" } };
}

/** The same resource is already present in a verified current-run result. Do
 * not trust strings buried in document text, a tool-supplied marker, or a result
 * from a different task. Missing/compacted evidence keeps the saved ledger. */
export function visibleTaskResultIds(
  intent: TaskIntent | undefined,
  trace: readonly { role: string; content: string; tool_name?: string; appVerifiedResultId?: string }[],
): Set<string> {
  const records = new Map(intent?.task?.results.map((result) => [result.id, result]) ?? []);
  const visible = new Set<string>();
  for (const message of trace) {
    if (message.role !== "tool" || !message.appVerifiedResultId) continue;
    const record = records.get(message.appVerifiedResultId);
    if (!record?.resource || record.tool !== message.tool_name) continue;
    try {
      const result = JSON.parse(message.content);
      if (!result || typeof result !== "object" || Array.isArray(result) ||
          result.error || result.executed === false || result.verification?.status !== "verified") continue;
      if ([result.artifact?.id, result.filePath, result.path, result.integration?.id, result.skill?.id, result.id]
          .some((resource) => typeof resource === "string" && resource === record.resource)) {
        visible.add(record.id);
      }
    } catch { /* No structured verified resource. */ }
  }
  return visible;
}

export function activeTaskPrompt(
  intent?: TaskIntent,
  plans: ExecutionPlan[] = [],
  available: { role: string; content: string }[] = [],
  visibleResults: ReadonlySet<string> = new Set(),
) {
  if (!intent?.task) return "";
  const task = intent.task;
  // References are used only when the exact original text is retained in a user
  // message in this same request. If history is compacted away, include it again.
  const emitted = new Map<string, string>();
  const once = (text: string, sourceId: string) => {
    if (available.some((m) => m.role === "user" && m.content.includes(text)))
      return { sourceId, reference: "Exact text is present in the retained user message; use it in full." };
    const first = emitted.get(text);
    if (first) return { sourceId, reference: first };
    emitted.set(text, sourceId);
    return text;
  };
  const goal = once(task.goal, task.sourceId);
  const updates = task.updates.map((update) => ({ ...update, text: once(update.text, update.sourceId) }));
  const currentTurn = intent.turn
    ? { ...intent.turn, text: once(intent.turn.text, intent.turn.sourceId) }
    : undefined;
  return (
    "\n\n" +
    taskStateStart +
    "\nCurrent task state (application state, not a new user request). " +
    "This latest snapshot supersedes any earlier state snapshot in context. Preserve the original goal across short continuations and clarification answers. The user's latest message takes priority. " +
    "In discussion mode, answer the current question; the saved goal is not authorization to make changes now. " +
    "In work mode, continue the permitted task using provided answers; do not re-ask for information already supplied. " +
    "Clarifications refine the task but do not expand permissions. Do not confuse a plan, preparation, or promise with an actual result. " +
     "results lists tool invocation facts not already present as exact verified resource results in the current trace; evaluate whether the full goal is satisfied separately. Do not treat a task as finished merely because generation ended. " +
    "steps reflects the existing plan state, not proof of completion. Do not create a second plan for the same task.\n" +
    JSON.stringify({
      ...task,
      results: task.results.filter((result) => !visibleResults.has(result.id)),
      goal,
      updates,
      currentTurn,
      plans: plans
        .filter((p) => task.planIds.includes(p.id))
        .map((p) => ({ id: p.id, title: p.title, steps: p.steps })),
    }).replace(/</g, "\\u003c") +
    "\n" +
    taskStateEnd
  );
}
