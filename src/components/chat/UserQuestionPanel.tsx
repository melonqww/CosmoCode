import { useEffect, useId, useRef } from "react";
import { t } from "../../i18n";
import type { UserQuestion } from "../../lib/userQuestions";
import "./UserQuestionPanel.css";
export function UserQuestionPanel({
  question,
  busy,
  waiting,
  onDraft,
  onReply,
  onStop,
}: {
  question: UserQuestion;
  busy: boolean;
  waiting: boolean;
  onDraft: (draft: NonNullable<UserQuestion["draft"]>) => void;
  onReply: (answer: string) => void;
  onStop: () => void;
}) {
  const id = useId(),
    root = useRef<HTMLDivElement>(null),
    custom = useRef<HTMLTextAreaElement>(null);
  const draft = question.draft,
    choice = draft?.choice,
    text = draft?.text ?? "",
    answer = typeof choice === "number" ? question.options[choice] : choice === "custom" ? text.trim() : "";
  const textOnly = !question.options.length;
  useEffect(() => {
    if (textOnly) custom.current?.focus();
    else root.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [question.id, textOnly]);
  return (
    <section className="user-question-panel" aria-labelledby={id} ref={root}>
      <div className="user-question-heading">
        <span>{t("Вопрос помощника")}</span>
        <small role="status">{t(waiting ? "Ждёт ответа" : "Продолжает работу")}</small>
      </div>
      <h2 id={id}>{question.question}</h2>
      <fieldset disabled={busy}>
        <legend className="sr-only">{t("Выберите ответ")}</legend>
        {question.options.map((option, index) => (
          <label className={"user-question-option " + (choice === index ? "selected" : "")} key={index}>
            <input
              type="radio"
              name={id}
              checked={choice === index}
              onChange={() => onDraft({ choice: index, text })}
            />
            <span>{option}</span>
          </label>
        ))}
        <label className={"user-question-option " + (choice === "custom" ? "selected" : "")}>
          <input
            type="radio"
            name={id}
            checked={choice === "custom"}
            onChange={() => {
              onDraft({ choice: "custom", text });
              queueMicrotask(() => custom.current?.focus());
            }}
          />
          <span>{t("Свой ответ")}</span>
        </label>
        {choice === "custom" && (
          <textarea
            ref={custom}
            aria-label={t("Свой ответ")}
            rows={2}
            maxLength={4000}
            value={text}
            placeholder={t("Напишите свой ответ…")}
            onChange={(e) => onDraft({ choice: "custom", text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && answer) {
                e.preventDefault();
                onReply(answer);
              }
            }}
          />
        )}
      </fieldset>
      <div className="user-question-actions">
        <button type="button" disabled={busy} onClick={onStop}>
          {t("Остановить задачу")}
        </button>
        <button
          type="button"
          className="question-submit"
          disabled={busy || !answer}
          onClick={() => onReply(answer!)}
        >
          {t(busy ? "Продолжаем…" : "Ответить")}
        </button>
      </div>
    </section>
  );
}
export function UserQuestionHistory({ questions }: { questions: UserQuestion[] }) {
  if (!questions.length) return null;
  return (
    <div className="user-question-history">
      {questions.map((q) => (
        <details key={q.id}>
          <summary>
            {t("Уточнение")}
            <span>
              {t(
                q.status === "answered"
                  ? "Ответ получен"
                  : q.status === "cancelled"
                    ? "Вопрос отменён"
                    : "Ждёт ответа",
              )}
            </span>
          </summary>
          <p>{q.question}</p>
          {q.answer && <p className="question-history-answer">{q.answer}</p>}
        </details>
      ))}
    </div>
  );
}
