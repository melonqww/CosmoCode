import type { ToolDefinition } from "./taskTools";
export type ExecutionStepStatus = "pending" | "in_progress" | "completed" | "failed" | "paused";
export type ExecutionStep = {
  id: string;
  text: string;
  status: ExecutionStepStatus;
  completionCriteria?: string;
  detail?: string;
};
export type ExecutionPlan = {
  completedAt?: number;
  completionReason?: "completed" | "user";
  completions?: ExecutionPlanCompletion[];
  id: string;
  title: string;
  steps: ExecutionStep[];
  createdAt: number;
  updatedAt: number;
  requestId: string;
};
const statuses: ExecutionStepStatus[] = ["pending", "in_progress", "completed", "failed", "paused"];
const normalize = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
function revisionRequested(query: string) {
  return /(?:измен|помен|передел|обнов|скоррект|исправ|добав|удал|убер|убра|замен|редакт|переимен|rename|change|modify|update|revise|edit|adjust|remove|replace|add).{0,100}(?:план|шаг|пункт|plan|step)|(?:план|шаг|пункт|plan|step).{0,100}(?:измен|помен|передел|обнов|скоррект|исправ|добав|удал|убер|убра|замен|редакт|переимен|rename|change|modify|update|revise|edit|adjust|remove|replace)/iu.test(
    query,
  );
}
function newPlanRequested(query: string) {
  return /(?:новый|другой|отдельный|ещ[её] один|new|another|separate).{0,25}(?:план|plan)/iu.test(query);
}
export const executionPlanTool: ToolDefinition = {
  type: "function",
  function: {
    name: "update_plan",
    description:
      "Maintain the task plan yourself. Use existing planId and step IDs; send changed steps only. Give new steps completionCriteria: observable success. Judge results against those criteria; tool success alone is insufficient. Use detail for the reason. Reopen completed steps if wrong. close only on user request, without claiming steps completed.",
    parameters: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["create", "update", "close"] },
        planId: { type: "string", maxLength: 80 },
        title: { type: "string", minLength: 1, maxLength: 120 },
        replaceSteps: { type: "boolean" },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 24,
          items: {
            type: "object",
            properties: {
              id: { type: "string", maxLength: 80 },
              text: { type: "string", minLength: 1, maxLength: 240 },
              completionCriteria: { type: "string", minLength: 1, maxLength: 500 },
              status: { type: "string", enum: statuses },
              detail: { type: "string", maxLength: 500 },
            },
            required: ["status"],
            additionalProperties: false,
          },
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
};
export function applyExecutionPlan(
  plans: ExecutionPlan[],
  args: Record<string, unknown>,
  requestId: string,
  query = "",
) {
  const revision = revisionRequested(query) && !newPlanRequested(query);
  let previous: ExecutionPlan | undefined;
  const explicitId = typeof args.planId === "string" && args.planId.trim() ? args.planId : undefined;
  if (explicitId) {
    previous = plans.find((plan) => plan.id === explicitId);
    if (!previous) throw Error("План не найден в этом чате. Используйте существующий planId.");
  } else if (
    args.operation === "update" ||
    (!newPlanRequested(query) && (args.operation !== "create" || revision))
  ) {
    const byTitle =
      typeof args.title === "string"
        ? plans.filter((plan) => normalize(plan.title) === normalize(args.title as string))
        : [];
    const mentioned = plans.filter((plan) => normalize(query).includes(normalize(plan.title)));
    previous =
      byTitle.sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
      mentioned.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!previous && (revision || args.operation === "update" || args.operation === "close"))
      previous =
        [...plans]
          .filter((plan) => args.operation !== "close" || !isExecutionPlanClosed(plan))
          .sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
        [...plans].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
  if (previous && !previous.completedAt && isExecutionPlanClosed(previous))
    previous = completeExecutionPlan(previous, "completed", previous.updatedAt);
  if (args.operation === "close") {
    if (!previous) throw Error("В чате нет плана для закрытия.");
    if (!planCloseRequested(query))
      throw Error(
        "Незавершённый план можно закрыть только по прямой просьбе пользователя. Иначе продолжайте шаги.",
      );
    const paused = {
      ...previous,
      steps: previous.steps.map((step) =>
        step.status === "in_progress" ? { ...step, status: "paused" as const } : step,
      ),
    };
    const plan = completeExecutionPlan(paused, "user");
    return { plan, created: false, plans: plans.map((item) => (item.id === plan.id ? plan : item)) };
  }
  if (args.operation === "update" && !previous)
    throw Error("В чате нет плана для обновления. Сначала создайте план.");
  if (!previous && plans.length >= 100)
    throw Error("В этом чате уже 100 планов. Продолжите существующий план.");
  const title = typeof args.title === "string" ? args.title.trim() : previous?.title;
  if (
    !title ||
    title.length > 120 ||
    !Array.isArray(args.steps) ||
    !args.steps.length ||
    args.steps.length > 24
  )
    throw Error("Укажите название нового плана и от 1 до 24 шагов.");
  const used = new Set<string>(),
    claimed = new Set<string>();
  const steps: ExecutionStep[] = args.steps.map((raw, index) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !statuses.includes(raw.status) ||
      (raw.text !== undefined && (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 240))
    )
      throw Error("Некорректный шаг. failed — не удалось выполнить, pending — ещё не выполнено.");
    if (
      raw.completionCriteria !== undefined &&
      (typeof raw.completionCriteria !== "string" ||
        !raw.completionCriteria.trim() ||
        raw.completionCriteria.length > 500)
    )
      throw Error("Условие завершения шага должно содержать от 1 до 500 символов.");
    const explicitStep = typeof raw.id === "string" && raw.id.trim() ? raw.id : undefined;
    let old = explicitStep ? previous?.steps.find((step) => step.id === explicitStep) : undefined;
    if (explicitStep && previous && !old) throw Error("Неизвестный id шага. Добавьте новый шаг без id.");
    if (!explicitStep && previous && typeof raw.text === "string")
      old = previous.steps.find(
        (step) => !claimed.has(step.id) && normalize(step.text) === normalize(raw.text),
      );
    // Full updates without IDs can retain positional identities; small patches need a matching text or ID.
    if (
      !old &&
      !explicitStep &&
      previous &&
      args.steps instanceof Array &&
      args.steps.length === previous.steps.length &&
      args.replaceSteps !== true
    )
      old = previous.steps[index];
    if (old) claimed.add(old.id);
    const stepId = old?.id ?? explicitStep ?? crypto.randomUUID();
    const text = typeof raw.text === "string" ? raw.text.trim() : old?.text;
    if (!text)
      throw Error("Для нового шага нужен текст; для обновления статуса укажите id существующего шага.");
    if (typeof stepId !== "string" || stepId.length > 80 || used.has(stepId))
      throw Error("Идентификаторы шагов должны быть уникальными.");
    used.add(stepId);
    return {
      id: stepId,
      text,
      status: raw.status,
      completionCriteria:
        typeof raw.completionCriteria === "string"
          ? raw.completionCriteria.trim()
          : (old?.completionCriteria ?? (!old ? text : undefined)),
      detail:
        typeof raw.detail === "string"
          ? raw.detail.slice(0, 500)
          : old?.status === raw.status
            ? old?.detail
            : undefined,
    };
  });
  const replace = args.replaceSteps === true || !previous;
  const merged = replace
    ? steps
    : [
        ...previous!.steps.map((step) => steps.find((next) => next.id === step.id) ?? step),
        ...steps.filter((step) => !previous!.steps.some((old) => old.id === step.id)),
      ];
  if (merged.length > 24) throw Error("В плане не более 24 шагов.");
  if (merged.filter((step) => step.status === "in_progress").length > 1)
    throw Error("Завершите или приостановите текущий шаг: в одном плане только один шаг может выполняться.");
  if (
    previous &&
    plans.some((plan) => plan === previous) &&
    title === previous.title &&
    JSON.stringify(merged) === JSON.stringify(previous.steps)
  )
    return { plan: previous, created: false, changed: false, plans };
  const now = Date.now();
  let plan: ExecutionPlan = {
    ...previous,
    id: previous?.id ?? crypto.randomUUID(),
    title,
    steps: merged,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    requestId,
  };
  if (!merged.every((step) => step.status === "completed")) {
    plan.completedAt = undefined;
    plan.completionReason = undefined;
  } else plan = completeExecutionPlan(plan, "completed", now);
  return {
    plan,
    created: !previous,
    plans: previous ? plans.map((item) => (item.id === plan.id ? plan : item)) : [...plans, plan],
  };
}
export function pauseExecutionPlans(plans: ExecutionPlan[], requestId?: string): ExecutionPlan[] {
  return plans.map((plan) =>
    (!requestId || plan.requestId === requestId) && plan.steps.some((step) => step.status === "in_progress")
      ? {
          ...plan,
          updatedAt: Date.now(),
          steps: plan.steps.map((step) =>
            step.status === "in_progress" ? { ...step, status: "paused" as const } : step,
          ),
        }
      : plan,
  );
}
export function executionPlansInstruction(plans: ExecutionPlan[], query = "") {
  const ordered = [...plans].sort((a, b) => b.updatedAt - a.updatedAt);
  const candidates = [
    ...ordered.filter((plan) => normalize(query).includes(normalize(plan.title))).slice(0, 2),
    ...ordered.slice(0, 3),
    ...ordered.filter((plan) => plan.steps.some((step) => step.status !== "completed")).slice(0, 2),
  ];
  const recent = [...new Map(candidates.map((plan) => [plan.id, plan])).values()]
    .slice(0, 5)
    .map((plan) => ({
      planId: plan.id,
      title: plan.title,
      steps: plan.steps.map(({ id, text, status, completionCriteria, detail }) => ({
        id,
        text,
        status,
        completionCriteria,
        detail: detail?.slice(0, 160),
      })),
    }));
  return (
    "\n\nExecution progress: YOU maintain plan status via update_plan in the ordinary tool loop; no separate model updates it for you. Use a plan for actual complex multi-step execution, not simple answers or a requested learning checklist/table. Keep existing planId and step IDs across turns and clarifications; never duplicate a plan to continue it. Write step text, criteria and detail in the user language. For new steps write concise completionCriteria: what observable result satisfies the user goal. For old steps without criteria, infer from the step and user request; add criteria when needed. Before actions mark the relevant step in_progress. After each finished stage or clarification, assess new facts and send changed steps with operation:update, planId and IDs, in the same tool batch or next round. Explain status changes briefly in detail. Completion is YOUR semantic decision: a successful save only proves persistence, not correctness. Inspect content or tests when the criterion requires it. Reopen completed steps as pending/in_progress/failed when errors invalidate their result, including plans previously completed. Failed means a terminal obstacle with a reason, paused means waiting, pending means not done. At most one in_progress step per plan. A promise, a proposed call or the end of an answer proves nothing. Before your final answer, reconcile EVERY relevant step against criteria and actual results; leave unresolved work pending/paused or failed with the reason. Do not mark the whole plan completed merely to finish. A final response does not close an unfinished task. A status/discussion question is not authorization to execute or revise unrelated plans. To reorder or replace steps use replaceSteps:true and preserve retained IDs. operation:close is ONLY for an explicit user request to archive a plan without completing its steps; otherwise complete it by your assessed step statuses. Plan updates affect chat metadata, not permissions. Existing plan state: " +
    JSON.stringify(recent)
  );
}

export function planCloseRequested(query: string) {
  return /(?:заверши|закрой|закончи|пометь|отметь|считай|close|finish|mark).{0,100}(?:план|plan)|(?:план|plan).{0,100}(?:заверш[её]н|закры|закончи|close|finish)/iu.test(
    query,
  );
}
export type ExecutionPlanCompletion = {
  id: string;
  title: string;
  steps: ExecutionStep[];
  finishedAt: number;
  reason: "completed" | "user";
};
export function isExecutionPlanClosed(plan: ExecutionPlan) {
  return (
    !!plan.completedAt || (!!plan.steps.length && plan.steps.every((step) => step.status === "completed"))
  );
}
export function completeExecutionPlan(
  plan: ExecutionPlan,
  reason: "completed" | "user",
  finishedAt = Date.now(),
): ExecutionPlan {
  if (plan.completedAt) return plan;
  const snapshot: ExecutionPlanCompletion = {
    id: crypto.randomUUID(),
    title: plan.title,
    steps: plan.steps.map((step) => ({ ...step })),
    finishedAt,
    reason,
  };
  return {
    ...plan,
    completedAt: finishedAt,
    completionReason: reason,
    completions: [...(plan.completions ?? []), snapshot],
  };
}
export function completedExecutionPlans(plans: ExecutionPlan[]) {
  return plans
    .flatMap((plan) =>
      plan.completions?.length
        ? plan.completions
        : isExecutionPlanClosed(plan)
          ? [
              {
                id: plan.id,
                title: plan.title,
                steps: plan.steps,
                finishedAt: plan.completedAt ?? plan.updatedAt,
                reason: plan.completionReason ?? ("completed" as const),
              },
            ]
          : [],
    )
    .sort((a, b) => b.finishedAt - a.finishedAt);
}
