import type { InferenceMessage } from "./localInference";
import type { TaskIntent } from "./activeTask";
export type UserQuestion = {
  id: string;
  requestId: string;
  question: string;
  options: string[];
  status: "pending" | "answered" | "cancelled";
  answer?: string;
  createdAt: number;
  answeredAt?: number;
  draft?: { choice: number | "custom"; text: string };
};
export function resumeQuestionTrace(
  trace: InferenceMessage[],
  questions: UserQuestion[],
): InferenceMessage[] {
  const messages = trace.map((entry) => {
    if (entry.role === "tool") {
      try {
        if (JSON.parse(entry.content).pending)
          return {
            ...entry,
            content: JSON.stringify({
              interrupted: true,
              executionState: "unknown",
              error:
                "Application restarted before this call completed. Inspect actual state before further mutations; a pending record does not prove whether it executed.",
            }),
          };
      } catch {}
    }
    return { ...entry };
  });
  const answers = questions
    .filter((q) => q.status === "answered")
    .map((q) => ({ questionId: q.id, question: q.question, answer: q.answer, status: q.status }));
  if (answers.length)
    messages.push({ role: "user", content: JSON.stringify({ clarification_answers: answers }) });
  return messages;
}
export type UserQuestionAnswer = { questionId: string; question: string; answer: string; status: "answered" };
export type KnownQuestionAnswer = { id: string; question: string; answer: string };
export function reusableTaskAnswers(
  answers: (KnownQuestionAnswer & { requestId: string })[],
  requestId: string,
  turnText: string,
) {
  // A later refinement may change an old answer. Only unchanged continuations can
  // automatically reuse another run's answer; current-run answers are always valid.
  const unchanged =
    /^(?:ну\s+|давай\s+|please\s+)?(?:продолжи|продолжай|дальше|continue|proceed|go ahead)[.!\s]*$/iu.test(
      turnText.trim(),
    );
  return answers.filter((answer) => answer.requestId === requestId || unchanged);
}
export function clarificationBlockReason(question: unknown, intent?: TaskIntent) {
  if (typeof question !== "string" || intent?.turn?.mode !== "work" || intent.task?.status !== "open")
    return "";
  const task = intent.task;
  if (
    !/(?:создай|создать|создавать|сделай|create|build)\s+(?:(?:мне|новый|свой|личный|a|new|personal)\s+){0,3}(?:скилл|навык|skill)(?:\s|[,!?;:]|$)/iu.test(
      task.goal,
    ) ||
    /проект|папк|каталог|путь|файл|\bapi\b|сервер|сервис|приложени|project|folder|path|file|server|service|application/iu.test(
      question,
    )
  )
    return "";
  const naming =
    /(?:как\s+(?:назвать|назов[её]м|назов[её]те)|(?:какое|каким).{0,25}(?:название|имя))|(?:название|имя).{0,35}(?:скилл|навык)|(?:what|which|how).{0,40}(?:name|\bcall\b)|(?:skill).{0,20}name|(?:slash|сл[эе]ш).{0,20}(?:команд|command)|(?:команд|command).{0,20}(?:slash|сл[эе]ш)/iu.test(
      question,
    );
  if (!naming) return "";
  const sources = [task.goal, ...task.updates.map((update) => update.text), intent.turn.text].join("\n");
  if (
    /(?:спроси|уточни|согласуй|предложи.{0,20}вариант|хочу\s+(?:сам|выбра)|я\s+(?:сам\s+)?выберу|ask me|let me choose|confirm with me).{0,80}(?:назва|назов|имя|команд|name|command)|(?:назва|назов|имя|команд|name|command).{0,80}(?:выберу|согласуй|спроси|choose myself|ask me)/iu.test(
      sources,
    )
  )
    return "";
  return "No clarification card was created: an optional skill name/command is not a blocker. Use a name already supplied, otherwise choose a short reversible English command from the task and save the skill. Do not invent a user answer or ask for permission to start. If the actual operation/result is missing, ask about that instead. Existing action approvals still apply.";
}
// Preserve numbers, paths and negations: only cosmetic variants are equivalent.
export const clarificationKey = (text: string) =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .trim()
    .replace(/[?!！？.]+$/u, "")
    .trim()
    .replace(/\s+/gu, " ");
/** Conservative bridge for an explicit request for missing input, not rhetorical
 * questions, quoted examples, optional follow-ups or statements of a blocker. */
export function clarificationFromText(text: string) {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/^\s*>.*$/gm, "")
    .trim();
  if (!prose || prose.length > 1000 || !/[?？]/u.test(prose)) return "";
  const asks =
    /(?:уточните|уточни|нужно\s+уточнить|нужн[а-яё]*\s+(?:информаци|уточнени)|како[йеяие]+\s+(?:формат|путь|результат|операци|вариант).{0,160}[?？]|что\s+именно.{0,160}[?？]|(?:please\s+)?(?:clarify|specify)|(?:which|what)\s+(?:format|path|operation|output|result).{0,160}\?)/iu.test(
      prose,
    );
  return asks ? prose : "";
}
export const questionTools = [
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Ask only a missing decision that materially changes the result or blocks safe execution, with 1 to 5 short choices. Use known answers and defaults for optional details. Always offers a custom answer. Returns pending immediately: continue independent work, then use wait_for_user before any action that needs the answer. Ask subsequent questions after the previous answer.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", minLength: 1, maxLength: 1000 },
          options: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            uniqueItems: true,
            items: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
        required: ["question", "options"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wait_for_user",
      description:
        "Wait for the answer to your clarification without running inference. Use when remaining work depends on the answer. If already answered, returns immediately.",
      parameters: {
        type: "object",
        properties: { questionId: { type: "string" } },
        additionalProperties: false,
      },
    },
  },
];
export const questionInstruction =
  "\nClarifications: use ask_user for a necessary user decision, not a final text response asking for information. Supply 1–5 concise choices in the user language; the application adds a free-text option. First read the current request, refinements, existing answers and actual files/tool results. Ask only when the missing answer materially changes the result or is required for safe execution. Explain the consequence briefly in the question. Do not ask for confirmation to start already authorized work. Choose a reversible default for optional names, skill commands, headings and formatting; mention it briefly in the result. For a clear extraction skill, text input and an extracted list are sufficient: do not invent mail servers, credentials or a need for another installed skill. Ask for the desired operation when it is absent, or for an ambiguous destination/destructive scope; never guess those. If the user explicitly requests a choice or questions, follow that preference. Do not ask again for information already supplied, including after compaction; the latest user correction takes priority over an older answer. One question at a time; after the answer you may ask another. ask_user returns immediately so you can continue INDEPENDENT work. Never guess the answer or perform dependent actions before it arrives. Use wait_for_user when blocked. Answers are delivered in tool results or user messages labelled clarification_answers. A clarification answer is not permission for actions requiring separate approval. Do not finish while a clarification is pending.";
export class UserQuestionSession {
  private delivered = new Set<string>();
  private wake: (() => void) | undefined;
  private cancelled = false;
  constructor(
    private requestId: string,
    private records: UserQuestion[],
    private changed: (records: UserQuestion[]) => void,
    private waiting: (waiting: boolean) => void,
  ) {}
  private publish() {
    this.changed(this.records.map((q) => ({ ...q, options: [...q.options] })));
  }
  pending() {
    return this.records.find((q) => q.status === "pending");
  }
  needsAnswer() {
    return !!this.pending() || this.records.some((q) => q.status === "answered" && !this.delivered.has(q.id));
  }
  askText(question: string, known: KnownQuestionAnswer[] = []) {
    return this.createQuestion(question, [], known, true);
  }
  ask(question: unknown, options: unknown, known: KnownQuestionAnswer[] = []) {
    return this.createQuestion(question, options, known, false);
  }
  private createQuestion(
    question: unknown,
    options: unknown,
    known: KnownQuestionAnswer[],
    textOnly: boolean,
  ) {
    if (this.cancelled) throw Error("Question session cancelled");
    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 1000 ||
      !Array.isArray(options) ||
      options.length < (textOnly ? 0 : 1) ||
      options.length > 5 ||
      options.some((o) => typeof o !== "string" || !o.trim() || o.length > 200) ||
      new Set(options.map((o) => o.trim())).size !== options.length
    )
      throw Error("Provide a question and 1 to 5 distinct short options");
    const pending = this.pending();
    if (pending) {
      if (clarificationKey(pending.question) === clarificationKey(question))
        return { questionId: pending.id, status: "pending" };
      throw Error(
        "Answer to the previous question is pending. Continue independent work or use wait_for_user.",
      );
    }
    const key = clarificationKey(question);
    const previous = [
      ...known,
      ...this.records
        .filter((q) => q.status === "answered" && q.answer)
        .map((q) => ({ id: q.id, question: q.question, answer: q.answer! })),
    ]
      .reverse()
      .find((q) => clarificationKey(q.question) === key);
    if (previous) {
      this.delivered.add(previous.id);
      return {
        questionId: previous.id,
        question: previous.question,
        answer: previous.answer,
        status: "answered" as const,
        reused: true,
      };
    }
    if (this.needsAnswer())
      throw Error("Read the previous answer with wait_for_user before asking the next question.");
    const record: UserQuestion = {
      id: crypto.randomUUID(),
      requestId: this.requestId,
      question: question.trim(),
      options: options.map((o) => o.trim()),
      status: "pending",
      createdAt: Date.now(),
      ...(textOnly ? { draft: { choice: "custom" as const, text: "" } } : {}),
    };
    this.records = [...this.records, record];
    this.publish();
    return { questionId: record.id, status: "pending" };
  }
  answer(id: string, answer: string) {
    if (this.cancelled) return false;
    const record = this.records.find((q) => q.id === id && q.status === "pending");
    if (!record || !answer.trim() || answer.length > 4000) return false;
    this.records = this.records.map((q) =>
      q.id === id ? { ...q, status: "answered", answer: answer.trim(), answeredAt: Date.now() } : q,
    );
    this.publish();
    this.wake?.();
    return true;
  }
  takeAnswers(): UserQuestionAnswer[] {
    const records = this.records.filter((q) => q.status === "answered" && !this.delivered.has(q.id));
    for (const q of records) this.delivered.add(q.id);
    return records.map((q) => ({
      questionId: q.id,
      question: q.question,
      answer: q.answer!,
      status: "answered",
    }));
  }
  async wait(id?: string): Promise<UserQuestionAnswer> {
    if (this.cancelled) throw Error("Question session cancelled");
    const record = id
      ? this.records.find((q) => q.id === id)
      : (this.pending() ?? this.records.find((q) => q.status === "answered" && !this.delivered.has(q.id)));
    if (!record || record.status === "cancelled") throw Error("No matching unanswered clarification");
    if (record.status === "pending") {
      try {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          if (this.cancelled || this.records.find((q) => q.id === record.id)?.status !== "pending") resolve();
          else this.waiting(true);
        });
      } finally {
        this.wake = undefined;
        this.waiting(false);
      }
    }
    if (this.cancelled) throw Error("Question session cancelled");
    const answered = this.records.find((q) => q.id === record.id)!;
    if (answered.status !== "answered") throw Error("Question was not answered");
    this.delivered.add(answered.id);
    return {
      questionId: answered.id,
      question: answered.question,
      answer: answered.answer!,
      status: "answered",
    };
  }
  cancel(preserve = false) {
    this.cancelled = true;
    if (!preserve) {
      this.records = this.records.map((q) => (q.status === "pending" ? { ...q, status: "cancelled" } : q));
      this.publish();
    }
    this.wake?.();
  }
}
