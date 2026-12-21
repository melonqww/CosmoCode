import { useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { t } from "../i18n";
import { SkillCommandMenu } from "./SkillCommandMenu";
import { SkillComposerHighlight } from "./SkillComposerHighlight";
import { CatalogSelect } from "./ui/CatalogSelect";
import { CloseIcon } from "./ui/CloseIcon";
import {
  addAutomation,
  clearAutomationError,
  deleteAutomation,
  dismissMissedAutomation,
  updateAutomation,
  type Automation,
  type AutomationChatMode,
  type AutomationSchedule,
} from "../lib/automations";
import { duplicateSkillCommand, skillInvocations } from "../lib/skillCommands";
import { useSkillCommands } from "../lib/useSkillCommands";
import type { Chat, Project } from "../types/workspace";
import "./AutomationsWorkspace.css";

const WEEKDAY_LABELS = [
  { id: 1, key: "Пн" },
  { id: 2, key: "Вт" },
  { id: 3, key: "Ср" },
  { id: 4, key: "Чт" },
  { id: 5, key: "Пт" },
  { id: 6, key: "Сб" },
  { id: 7, key: "Вс" },
];

function formatSchedule(schedule: AutomationSchedule): string {
  if (schedule.kind === "daily") {
    return t("Ежедневно в {{time}}", { time: schedule.time });
  }
  if (schedule.kind === "weekly") {
    const names = (schedule.days ?? [])
      .map((d) => WEEKDAY_LABELS.find((w) => w.id === d)?.key)
      .filter(Boolean)
      .map((k) => t(k!))
      .join(", ");
    return t("По дням ({{days}}) в {{time}}", { days: names || t("Пн"), time: schedule.time });
  }
  if (schedule.kind === "interval") {
    return t("Каждые {{minutes}} мин.", { minutes: schedule.everyMinutes });
  }
  return t("Одноразово: {{date}}", {
    date: schedule.runAt ? new Date(schedule.runAt).toLocaleString() : "—",
  });
}

function toLocalDatetimeInput(value: Date | string): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return defaultOnceDatetime();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultOnceDatetime(): string {
  return toLocalDatetimeInput(new Date(Date.now() + 60 * 60_000));
}

export function AutomationsWorkspace({
  sidebarControl,
  automations,
  projects,
  chats,
  busyRunning,
  runningAutomationIds = [],
  onCreateWithAi,
  onRunNow,
  onOpenChat,
}: {
  sidebarControl: ReactNode;
  automations: Automation[];
  projects: Project[];
  chats: Chat[];
  busyRunning: boolean;
  runningAutomationIds?: string[];
  onCreateWithAi: () => void;
  onRunNow: (automation: Automation) => void;
  onOpenChat: (chatId: string) => void;
}) {
  useTranslation();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleKind, setScheduleKind] = useState<AutomationSchedule["kind"]>("daily");
  const [time, setTime] = useState("09:00");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [everyMinutes, setEveryMinutes] = useState(60);
  const [runAt, setRunAt] = useState(defaultOnceDatetime());
  const [notifyOnStart, setNotifyOnStart] = useState(true);
  const [projectId, setProjectId] = useState<string>("");
  const [chatMode, setChatMode] = useState<AutomationChatMode>("new_each_run");
  const [targetChatId, setTargetChatId] = useState<string>("");
  const [formError, setFormError] = useState("");

  const promptRef = useRef<HTMLTextAreaElement>(null);
  const skillCommands = useSkillCommands(prompt, setPrompt, promptRef, `automation-${editingId ?? "new"}`, !modalOpen);
  const promptRanges = useMemo(() => skillInvocations(prompt), [prompt]);

  const availableChats = useMemo(
    () =>
      chats.filter(
        (chat) =>
          !chat.archived &&
          !chat.forkRootId &&
          !chat.parentChatId &&
          (projectId ? chat.projectId === projectId : !chat.projectId),
      ),
    [chats, projectId],
  );

  const scheduleOptions = [
    { value: "daily", label: t("Ежедневно") },
    { value: "weekly", label: t("По дням недели") },
    { value: "interval", label: t("По интервалу") },
    { value: "once", label: t("Одноразово") },
  ];

  const projectOptions = useMemo(
    () => [
      { value: "", label: t("Без привязки к проекту") },
      ...projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects],
  );

  const chatModeOptions = [
    { value: "new_each_run", label: t("Новый чат при каждом запуске") },
    { value: "reuse_new", label: t("Создать один чат и продолжать в нём") },
    { value: "existing", label: t("Конкретный существующий чат") },
  ];

  const existingChatOptions = useMemo(
    () =>
      availableChats.length
        ? availableChats.map((c) => ({ value: c.id, label: c.title }))
        : [{ value: "", label: t("Нет доступных чатов") }],
    [availableChats],
  );

  function openCreateModal() {
    setEditingId(null);
    setName("");
    setDescription("");
    setPrompt("");
    setScheduleKind("daily");
    setTime("09:00");
    setDays([1, 2, 3, 4, 5]);
    setEveryMinutes(60);
    setRunAt(defaultOnceDatetime());
    setNotifyOnStart(true);
    setProjectId("");
    setChatMode("new_each_run");
    setTargetChatId("");
    setFormError("");
    setModalOpen(true);
  }

  function openEditModal(item: Automation) {
    setEditingId(item.id);
    setName(item.name);
    setDescription(item.description ?? "");
    const normalizedPrompt =
      item.goalMode && !/^\/goal\b/i.test(item.prompt.trim()) ? `/goal ${item.prompt}` : item.prompt;
    setPrompt(normalizedPrompt);
    setScheduleKind(item.schedule.kind);
    setTime(item.schedule.kind === "daily" || item.schedule.kind === "weekly" ? item.schedule.time : "09:00");
    setDays(item.schedule.kind === "weekly" ? item.schedule.days : [1, 2, 3, 4, 5]);
    setEveryMinutes(item.schedule.kind === "interval" ? item.schedule.everyMinutes : 60);
    setRunAt(item.schedule.kind === "once" ? toLocalDatetimeInput(item.schedule.runAt) : defaultOnceDatetime());
    setNotifyOnStart(item.notifyOnStart !== false);
    setProjectId(item.projectId ?? "");
    const resolvedMode: AutomationChatMode =
      item.chatMode ?? (item.targetChatId ? "existing" : "new_each_run");
    setChatMode(resolvedMode);
    setTargetChatId(item.targetChatId ?? "");
    setFormError("");
    setModalOpen(true);
  }

  function toggleDay(day: number) {
    setDays((current) =>
      current.includes(day)
        ? current.length > 1
          ? current.filter((d) => d !== day)
          : current
        : [...current, day].sort((a, b) => a - b),
    );
  }

  function handleSave() {
    if (!name.trim() || !prompt.trim()) {
      setFormError(t("Укажите название и инструкцию для автоматизации."));
      return;
    }
    const dup = duplicateSkillCommand(prompt);
    if (dup) {
      setFormError(
        t("Скилл /{{command}} уже есть в поле ввода. Его нельзя добавить дважды.", { command: dup }),
      );
      return;
    }
    if (chatMode === "existing" && !targetChatId) {
      setFormError(t("Выберите существующий чат или смените режим чата."));
      return;
    }
    let schedule: AutomationSchedule;
    if (scheduleKind === "daily") {
      schedule = { kind: "daily", time: time || "09:00" };
    } else if (scheduleKind === "weekly") {
      schedule = { kind: "weekly", days: days.length ? days : [1], time: time || "09:00" };
    } else if (scheduleKind === "interval") {
      schedule = { kind: "interval", everyMinutes: Math.max(5, Math.min(10080, Number(everyMinutes) || 60)) };
    } else {
      const dt = new Date(runAt);
      if (Number.isNaN(dt.getTime())) {
        setFormError(t("Укажите корректную дату и время запуска."));
        return;
      }
      if (!editingId && dt.getTime() <= Date.now()) {
        setFormError(t("Выберите дату и время в будущем."));
        return;
      }
      schedule = { kind: "once", runAt: dt.toISOString() };
    }

    const nextTargetChatId =
      chatMode === "existing"
        ? targetChatId || null
        : chatMode === "reuse_new"
          ? editingId
            ? automations.find((a) => a.id === editingId)?.targetChatId ?? null
            : null
          : null;

    const hasGoalSlash = /(?:^|\s)\/goal(?:\s|$)/i.test(prompt);

    if (editingId) {
      updateAutomation(editingId, {
        name: name.trim(),
        description: description.trim().slice(0, 300),
        prompt: prompt.trim(),
        schedule,
        goalMode: hasGoalSlash,
        notifyOnStart,
        projectId: projectId || null,
        chatMode,
        targetChatId: nextTargetChatId,
        lastError: null,
      });
    } else {
      addAutomation({
        name: name.trim(),
        description: description.trim().slice(0, 300),
        prompt: prompt.trim(),
        schedule,
        goalMode: hasGoalSlash,
        notifyOnStart,
        enabled: true,
        projectId: projectId || null,
        chatMode,
        targetChatId: nextTargetChatId,
      });
    }
    setModalOpen(false);
  }

  return (
    <div className="automations-workspace">
      <header className="automations-header">
        <div className="automations-header-left">
          {sidebarControl}
          <div>
            <h1>{t("Автоматизации")}</h1>
            <p>
              {t(
                "Задачи по расписанию на вашем компьютере. Работают в фоне с очередью запусков и режимом /goal.",
              )}
            </p>
          </div>
        </div>
        <div className="automations-header-actions">
          <button type="button" className="automations-btn" onClick={openCreateModal}>
            {t("Создать вручную")}
          </button>
          <button type="button" className="automations-btn primary" onClick={onCreateWithAi}>
            {t("Создать с ИИ")}
          </button>
        </div>
      </header>

      {automations.length === 0 ? (
        <section className="automations-empty">
          <h2>{t("Пока нет автоматизаций")}</h2>
          <p>
            {t(
              "Создайте задачу вручную или опишите её ИИ через /automation — например, ночной аудит проекта или утреннюю сводку заметок.",
            )}
          </p>
          <div className="automations-header-actions">
            <button type="button" className="automations-btn primary" onClick={onCreateWithAi}>
              {t("Создать с ИИ")}
            </button>
            <button type="button" className="automations-btn" onClick={openCreateModal}>
              {t("Создать вручную")}
            </button>
          </div>
        </section>
      ) : (
        <div className="automations-list">
          {automations.map((item) => {
            const linkedProject = item.projectId ? projects.find((p) => p.id === item.projectId) : null;
            const linkedChat = item.targetChatId
              ? chats.find((c) => c.id === item.targetChatId && !c.archived)
              : null;
            const hasGoal = item.goalMode || /(?:^|\s)\/goal(?:\s|$)/i.test(item.prompt);
            return (
              <article key={item.id} className={`automation-card${item.enabled ? "" : " disabled"}`}>
                <div className="automation-card-top">
                  <div className="automation-card-title-row">
                    <h3>{item.name}</h3>
                    {hasGoal && <span className="automation-badge goal">/goal</span>}
                    {linkedProject && <span className="automation-badge">{linkedProject.name}</span>}
                    {linkedChat ? (
                      <span className="automation-badge">
                        {t("Чат")}: {linkedChat.title}
                      </span>
                    ) : item.chatMode === "reuse_new" ? (
                      <span className="automation-badge">{t("Один общий чат")}</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={item.name}
                    aria-checked={item.enabled}
                    className={"toggle " + (item.enabled ? "on" : "")}
                    onClick={() => updateAutomation(item.id, { enabled: !item.enabled })}
                  >
                    <span />
                  </button>
                </div>

                {item.description && <p className="automation-card-description">{item.description}</p>}
                <p className="automation-prompt">{item.prompt}</p>

                {item.lastError && (
                  <div className="automation-card-error" role="alert">
                    <span>{item.lastError}</span>
                    <button type="button" onClick={() => clearAutomationError(item.id)}>
                      {t("Скрыть")}
                    </button>
                  </div>
                )}

                {(item.missedRuns?.length ?? 0) > 0 && (
                  <div className="automation-card-missed" role="status">
                    <span>
                      {t("Пропущен запуск по расписанию ({{time}}). Задача ещё актуальна?", {
                        time: new Date(item.missedRuns![0].scheduledAt).toLocaleString(),
                      })}
                    </span>
                    <div className="automations-header-actions">
                      <button
                        type="button"
                        className="automations-btn primary"
                        disabled={busyRunning || runningAutomationIds.includes(item.id)}
                        onClick={() => onRunNow(item)}
                      >
                        {t("Запустить сейчас")}
                      </button>
                      <button
                        type="button"
                        className="automations-btn"
                        onClick={() => dismissMissedAutomation(item.id)}
                      >
                        {t("Пропустить")}
                      </button>
                    </div>
                  </div>
                )}

                <div className="automation-meta">
                  <span>{formatSchedule(item.schedule)}</span>
                  {item.enabled && item.nextRunAt && (
                    <span>
                      {t("Следующий запуск")}: {new Date(item.nextRunAt).toLocaleString()}
                    </span>
                  )}
                  {item.lastRunAt && (
                    <span>
                      {t("Последний запуск")}: {new Date(item.lastRunAt).toLocaleString()}
                    </span>
                  )}
                </div>

                <div className="automation-card-footer">
                  <div className="automation-history">
                    {(item.history ?? []).slice(0, 4).map((run) => (
                      <button
                        key={run.id}
                        type="button"
                        className={`automation-history-pill${run.status === "error" ? " error" : ""}`}
                        data-tooltip={run.error || undefined}
                        disabled={!run.chatId}
                        onClick={() => run.chatId && onOpenChat(run.chatId)}
                      >
                        {new Date(run.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        {run.status === "error" ? " !" : ""}
                      </button>
                    ))}
                  </div>
                  <div className="automations-header-actions">
                    <button
                      type="button"
                      className="automations-btn"
                      disabled={busyRunning || runningAutomationIds.includes(item.id)}
                      onClick={() => onRunNow(item)}
                    >
                      {runningAutomationIds.includes(item.id) ? t("Выполняется…") : t("Запустить сейчас")}
                    </button>
                    <button type="button" className="automations-btn" onClick={() => openEditModal(item)}>
                      {t("Изменить")}
                    </button>
                    <button
                      type="button"
                      className="automations-btn danger"
                      onClick={() => deleteAutomation(item.id)}
                    >
                      {t("Удалить")}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setModalOpen(false);
          }}
        >
          <div
            className="automation-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? t("Редактировать автоматизацию") : t("Новая автоматизация")}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !skillCommands.open) setModalOpen(false);
            }}
          >
            <header className="automation-dialog-header">
              <h2>{editingId ? t("Редактировать автоматизацию") : t("Новая автоматизация")}</h2>
              <button
                type="button"
                className="automation-dialog-close"
                aria-label={t("Закрыть")}
                onClick={() => setModalOpen(false)}
              >
                <CloseIcon size={16} />
              </button>
            </header>

            <div className="automation-dialog-body">
              <div className="automation-field">
                <label>{t("Название")}</label>
                <input
                  className="automation-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("Например: Утренняя сводка по проекту")}
                />
              </div>

              <div className="automation-field">
                <label>{t("Описание задачи (необязательно)")}</label>
                <input
                  className="automation-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("Короткое описание для себя: зачем нужна эта автоматизация")}
                />
              </div>

              <div className="automation-field">
                <label>{t("Инструкция для модели")}</label>
                <div className="automation-prompt-editor">
                  {skillCommands.open && (
                    <SkillCommandMenu
                      listId={skillCommands.listId}
                      skills={skillCommands.matches}
                      active={skillCommands.active}
                      usedIds={skillCommands.usedIds}
                      warning={skillCommands.warning}
                      onChoose={skillCommands.choose}
                    />
                  )}
                  <div className="automation-prompt-surface">
                    {promptRanges.length > 0 && (
                      <SkillComposerHighlight text={prompt} ranges={promptRanges} input={promptRef} />
                    )}
                    <textarea
                      ref={promptRef}
                      className={`automation-textarea${promptRanges.length > 0 ? " has-highlight" : ""}`}
                      value={prompt}
                      onChange={(e) => {
                        setPrompt(e.target.value);
                        skillCommands.updateCursor();
                      }}
                      onFocus={() => {
                        skillCommands.focus();
                      }}
                      onBlur={() => skillCommands.blur()}
                      onKeyUp={() => skillCommands.updateCursor()}
                      onClick={() => skillCommands.updateCursor()}
                      onKeyDown={(e) => {
                        if (skillCommands.onKeyDown(e)) return;
                      }}
                      placeholder={t("Опишите, что сделать. Можно начать с /goal или выбрать скилл через /…")}
                    />
                  </div>
                </div>
                {skillCommands.warning ? (
                  <span className="automation-form-error">{skillCommands.warning}</span>
                ) : (
                  <span className="automation-field-hint">
                    {t("Поддерживаются слэш-команды: введите / чтобы выбрать /goal или любой скилл.")}
                  </span>
                )}
              </div>

              <div className="automation-form-row">
                <div className="automation-field">
                  <label>{t("Расписание")}</label>
                  <CatalogSelect
                    label={t("Расписание")}
                    value={scheduleKind}
                    options={scheduleOptions}
                    onChange={(v) => setScheduleKind(v as AutomationSchedule["kind"])}
                  />
                </div>

                {(scheduleKind === "daily" || scheduleKind === "weekly") && (
                  <div className="automation-field">
                    <label>{t("Время")}</label>
                    <input
                      className="automation-input"
                      type="time"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                    />
                  </div>
                )}

                {scheduleKind === "interval" && (
                  <div className="automation-field">
                    <label>{t("Интервал (минут)")}</label>
                    <input
                      className="automation-input"
                      type="number"
                      min={5}
                      max={10080}
                      value={everyMinutes}
                      onChange={(e) => setEveryMinutes(Number(e.target.value))}
                    />
                  </div>
                )}

                {scheduleKind === "once" && (
                  <div className="automation-field">
                    <label>{t("Дата и время")}</label>
                    <input
                      className="automation-input"
                      type="datetime-local"
                      value={runAt}
                      onChange={(e) => setRunAt(e.target.value)}
                    />
                  </div>
                )}
              </div>

              {scheduleKind === "weekly" && (
                <div className="automation-field">
                  <label>{t("Дни недели")}</label>
                  <div className="automation-days">
                    {WEEKDAY_LABELS.map((day) => (
                      <button
                        key={day.id}
                        type="button"
                        className={`automation-day-btn${days.includes(day.id) ? " active" : ""}`}
                        onClick={() => toggleDay(day.id)}
                      >
                        {t(day.key)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="automation-form-row">
                <div className="automation-field">
                  <label>{t("Проект (необязательно)")}</label>
                  <CatalogSelect
                    label={t("Проект (необязательно)")}
                    value={projectId}
                    options={projectOptions}
                    onChange={(v) => {
                      setProjectId(v);
                      setTargetChatId("");
                    }}
                  />
                </div>

                <div className="automation-field">
                  <label>{t("Режим чата")}</label>
                  <CatalogSelect
                    label={t("Режим чата")}
                    value={chatMode}
                    options={chatModeOptions}
                    onChange={(v) => {
                      const mode = v as AutomationChatMode;
                      setChatMode(mode);
                      if (mode === "existing" && !targetChatId && availableChats[0]) {
                        setTargetChatId(availableChats[0].id);
                      }
                    }}
                  />
                </div>
              </div>

              {chatMode === "existing" && (
                <div className="automation-field">
                  <label>{t("Выберите чат")}</label>
                  <CatalogSelect
                    label={t("Выберите чат")}
                    value={targetChatId}
                    options={existingChatOptions}
                    onChange={(v) => setTargetChatId(v)}
                  />
                </div>
              )}

              <div className="automation-goal-row">
                <div>
                  <strong>{t("Уведомление при запуске")}</strong>
                  <small>{t("Сообщать, когда автоматизация запускается в фоне.")}</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Уведомление при запуске")}
                  aria-checked={notifyOnStart}
                  className={"toggle " + (notifyOnStart ? "on" : "")}
                  onClick={() => setNotifyOnStart((v) => !v)}
                >
                  <span />
                </button>
              </div>

              {formError && <div className="automation-form-error">{formError}</div>}
            </div>

            <footer className="automation-dialog-footer">
              <button type="button" className="automations-btn" onClick={() => setModalOpen(false)}>
                {t("Отмена")}
              </button>
              <button type="button" className="automations-btn primary" onClick={handleSave}>
                {t("Сохранить")}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
