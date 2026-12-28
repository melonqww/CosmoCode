import {
  cancelResourceTask,
  describeResourceWait,
  pauseResourceTask,
  promoteResourceTask,
  type ResourceTask,
} from "../../lib/resourceScheduler";
import { modelDisplayName } from "../../lib/modelCatalog";
import { t } from "../../i18n";
import { SourceList } from "./SourceList";
import { SubagentList, type SubagentRef } from "./SubagentList";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AssistantText } from "./AssistantText";
import { CopyResultIcon, DisclosureIcon, TerminalIcon } from "../ui/Icons";
import {
  formatDuration,
  runElapsed,
  isRunActive,
  type AgentEvent,
  type AgentRun,
  type ToolSource,
} from "../../lib/chatLifecycle";
import { integrationActivity, integrationActivityTitle } from "../../lib/integrationActivity";
import { UserQuestionHistory } from "./UserQuestionPanel";
import type { UserQuestion } from "../../lib/userQuestions";

export function AgentActivity({
  events,
  run,
  sources = [],
  resource,
  questions = [],
  onOpenSubagent,
  isImageJob = false,
  isAudioJob = false,
  isVideoJob = false,
}: {
  isImageJob?: boolean;
  isAudioJob?: boolean;
  isVideoJob?: boolean;
  questions?: UserQuestion[];
  resource?: ResourceTask;
  events: AgentEvent[];
  run?: AgentRun;
  sources?: ToolSource[];
  onOpenSubagent?: (subagentId: string) => void;
}) {
  const active = isRunActive(run);
  const [open, setOpen] = useState(active);
  const wasActiveRef = useRef(active);
  useEffect(() => {
    if (wasActiveRef.current && !active) setOpen(false);
    wasActiveRef.current = active;
  }, [active]);
  const waitInfo =
    active && resource?.status === "waiting"
      ? describeResourceWait(resource, modelDisplayName)
      : null;
  const subagents = useMemo(() => {
    const latest = new Map<string, SubagentRef>();
    for (const event of events) if (event.subagent?.id) latest.set(event.subagent.id,event.subagent);
    return [...latest.values()];
  },[events]);
  return (
    <section className="agent-activity" aria-label={t("Ход работы")}>
      <div className="activity-status-row">
        {sources.length > 0 && <SourceList sources={sources} />}
        {subagents.length > 0 && (
          <SubagentList subagents={subagents} onOpenSubagent={onOpenSubagent} />
        )}
        <button
          type="button"
          className="activity-summary"
          disabled={run?.status === "compacting"}
          aria-expanded={run?.status === "compacting" ? undefined : open}
          onClick={() => setOpen((value) => !value)}
        >
          {active && run?.status !== "waiting" && <span className="activity-spinner" aria-hidden="true" />}
          <ActivityHeading run={run} resource={resource} active={active} isImageJob={isImageJob} isAudioJob={isAudioJob} isVideoJob={isVideoJob} />
          {run?.status !== "compacting" && <DisclosureIcon className="activity-chevron" direction="right" />}
          {run?.demo && <span className="activity-demo">{t("Демо")}</span>}
        </button>
      </div>
      {active && resource?.status === "waiting" && waitInfo && (
        <div className="resource-wait-status" role="status">
          <div className="resource-wait-head">
            <span>{waitInfo.headline}</span>
            <span className="resource-wait-meta">
              {resource.paused || resource.reason === "paused" ? (
                <span className="resource-wait-badge paused">{t("Пауза")}</span>
              ) : (resource.queuePosition ?? 0) > 0 ? (
                <span className="resource-wait-badge">
                  {t("Очередь #{{pos}}", { pos: resource.queuePosition })}
                </span>
              ) : null}
              {resource.priority === "urgent" && (
                <span className="resource-wait-badge urgent">{t("Срочно")}</span>
              )}
              {resource.priority === "background" && (
                <span className="resource-wait-badge">{t("Фоновая")}</span>
              )}
            </span>
          </div>
          {waitInfo.detail && <small>{waitInfo.detail}</small>}
          <div className="resource-wait-actions">
            <button
              type="button"
              className="resource-wait-btn"
              onClick={() => void pauseResourceTask(resource.requestId, !resource.paused).catch(() => {})}
            >
              {resource.paused ? t("Продолжить") : t("Пауза")}
            </button>
            {!resource.paused &&
              resource.priority !== "urgent" &&
              (resource.queuePosition ?? 0) > 1 && (
                <button
                  type="button"
                  className="resource-wait-btn"
                  onClick={() => void promoteResourceTask(resource.requestId).catch(() => {})}
                >
                  {t("Пропустить вперёд")}
                </button>
              )}
            <button
              type="button"
              className="resource-wait-btn danger"
              onClick={() => void cancelResourceTask(resource.requestId).catch(() => {})}
            >
              {t("Отменить")}
            </button>
          </div>
        </div>
      )}
      {open && run?.status !== "compacting" && (
        <div className="activity-events">
          {events.map((event,index)=>(<ActivityEvent key={event.id ?? `${event.kind}-${index}`} event={event} active={active} finishedAt={run?.finishedAt} interrupted={run?.status === "interrupted"}/>))}
          <UserQuestionHistory questions={questions} />
        </div>
      )}
      {run?.status === "compacting" && (
        <div className="compaction-status" role="status">
          <span className="activity-spinner" />
          {t("Сокращаем историю. Скоро продолжим.")}
        </div>
      )}
    </section>
  );
}
// One shared timer; only the heading and rows displaying live duration subscribe.
const clockListeners=new Set<(time:number)=>void>();
let clockTimer:number|undefined;
function subscribeActivityClock(listener:(time:number)=>void){
  clockListeners.add(listener); listener(Date.now());
  if(clockTimer===undefined)clockTimer=window.setInterval(()=>{const now=Date.now();for(const update of clockListeners)update(now);},250);
  return ()=>{clockListeners.delete(listener);if(!clockListeners.size&&clockTimer!==undefined){window.clearInterval(clockTimer);clockTimer=undefined;}};
}
function useActivityClock(active:boolean){
  const [now, setNow] = useState(()=>Date.now());
  useEffect(() => {
    if (!active) return;
    return subscribeActivityClock(setNow);
  }, [active]);
  return now;
}
function ActivityHeading({run,resource,active,isImageJob,isAudioJob,isVideoJob}:{run?:AgentRun;resource?:ResourceTask;active:boolean;isImageJob:boolean;isAudioJob:boolean;isVideoJob:boolean}){
  useTranslation();
  const now=useActivityClock(active && !!run && run.status!=="waiting" && run.status!=="compacting");
  const elapsed = run ? formatDuration(runElapsed(run, now)) : "";
  const heading =
    run?.status === "waiting"
      ? t("Ждёт ответа")
      : resource?.status === "waiting" && active
        ? resource.paused || resource.reason === "paused"
          ? t("На паузе · {{value0}}", { value0: elapsed })
          : t("Ожидает ресурсов · {{value0}}", { value0: elapsed })
        : !run
          ? t("Ход работы")
          : run.status === "compacting"
            ? t("Сжатие контекста · {{value0}}", { value0: elapsed })
            : run.status === "running"
              ? isVideoJob? t("Video generation")+" · "+elapsed : isAudioJob? t("Audio generation")+" · "+elapsed
                : isImageJob
                ? t("Генерация изображения") + " · " + elapsed
                : run.stage === "answer"
                ? t("Готовит ответ · {{value0}}", { value0: elapsed })
                : t("Работает · {{value0}}", { value0: elapsed })
              : run.status === "interrupted"
                ? run.interruptedReason === "restart"
                  ? t("На паузе после перезапуска · {{value0}}", { value0: elapsed })
                  : run.interruptedReason === "budget"
                    ? t("Приостановлено по лимиту бюджета · {{value0}}", { value0: elapsed })
                    : t("Прервано · {{value0}}", { value0: elapsed })
                : t("Выполнено за {{value0}}", { value0: elapsed });
  return <span>{heading}</span>;
}
const ActivityEvent=memo(function ActivityEvent({event,active,finishedAt,interrupted}:{event:AgentEvent;active:boolean;finishedAt?:number;interrupted:boolean}){
  useTranslation();
  const displayDuration=event.kind==="reasoning"||event.kind==="command"||event.kind==="compaction"||event.toolName==="update_plan"||event.toolName==="save_plan_artifact";
  const now=useActivityClock(active&&displayDuration&&!!event.startedAt&&event.finishedAt===undefined&&finishedAt===undefined);
  if (event.toolName === "ask_user" || event.toolName === "wait_for_user") return null;
  if (event.kind === "text")
    return (
      <div className="activity-message message-text">
        <AssistantText text={event.detail ?? ""} />
      </div>
    );
  const working = event.status === "running" && active;
  const integration = integrationActivity(event);
  const duration = event.startedAt
    ? formatDuration((event.finishedAt ?? finishedAt ?? now) - event.startedAt)
    : "";
  const title = integration
    ? integrationActivityTitle(event, working)
    : event.kind === "reasoning"
      ? t("Рассуждение{{value0}}", { value0: duration ? ` · ${duration}` : "" })
      : event.kind === "edit"
        ? t("Редактирование {{value0}}", { value0: event.filePath ?? t("файла") })
        : event.kind === "command"
          ? `${working ? t("Выполняется команда") : event.status === "interrupted" ? t("Прервана команда") : event.status === "failed" ? t("Команда завершилась с ошибкой") : t("Выполнена команда")} ${event.command ?? event.title}`
          : event.toolName === "spawn_subagent"
            ? event.subagent?.name
              ? working
                ? event.subagent.modelDisplayName
                  ? t("Субагент работает: {{name}} · {{model}}", {
                      name: event.subagent.name,
                      model: event.subagent.modelDisplayName,
                    })
                  : t("Субагент работает: {{name}}", { name: event.subagent.name })
                : event.subagent.modelDisplayName
                  ? t("Субагент создан: {{name}} · {{model}}", {
                      name: event.subagent.name,
                      model: event.subagent.modelDisplayName,
                    })
                  : t("Субагент создан: {{name}}", { name: event.subagent.name })
              : t("Создание субагента")
            : event.toolName === "message_parent"
              ? working
                ? t("Отправка сообщения родителю")
                : t("Отправил сообщение родителю")
              : event.toolName === "model_handoff"
                ? event.title
                : t(event.title);
  if (event.toolName === "update_plan" || event.toolName === "save_plan_artifact")
    return (
      <div className={"agent-event tool " + (event.status ?? "")}>
        <div className="plan-event-row" role={working ? "status" : undefined}>
          <EventIcon kind="tool" />
          <span className="event-title">
            {event.title === "Шаги плана" ? t("Создание плана") : title}
          </span>
          {duration && <span className="event-duration">{duration}</span>}
          {working && <span className="activity-spinner" aria-label={t("Выполняется")} />}
        </div>
      </div>
    );
  if (event.kind === "compaction")
    return (
      <div className={"agent-event compaction " + (event.status ?? "")}>
        <div className="compaction-event-row">
          <EventIcon kind="compaction" />
          <span className="event-title">{t("Сжатие контекста")}</span>
          {duration && <span className="event-duration">{duration}</span>}
          {working && <span className="activity-spinner" aria-label={t("Выполняется")} />}
        </div>
      </div>
    );
  return (
    <details
      className={`agent-event ${event.kind} ${event.status ?? ""}`}
    >
      <summary>
        <EventIcon kind={event.kind} />
        <span className="event-title">{title}</span>
        {event.kind === "command" && duration && <span className="event-duration">{duration}</span>}
        {event.kind === "edit" && (
          <span className="edit-counts">
            <b>+{event.added ?? 0}</b>
            <span>−{event.removed ?? 0}</span>
          </span>
        )}
        {working && <span className="activity-spinner" aria-label={t("Выполняется")} />}
        <DisclosureIcon className="event-chevron" direction="right" />
      </summary>
      {integration ? (
        <div className="event-detail integration-event-detail">
          <dl>
            {integration.query && (
              <>
                <dt>{t("Запрос")}</dt>
                <dd>{integration.query}</dd>
              </>
            )}
            {integration.name && (
              <>
                <dt>{t(integration.kind === "skill" ? "Скилл" : "MCP-сервер")}</dt>
                <dd>{integration.name}</dd>
              </>
            )}
            {integration.id && integration.id !== integration.name && (
              <>
                <dt>ID</dt>
                <dd>{integration.id}</dd>
              </>
            )}
            {integration.resource && (
              <>
                <dt>{t("Файл")}</dt>
                <dd>{integration.resource}</dd>
              </>
            )}
            {integration.tool && (
              <>
                <dt>{t("Инструмент")}</dt>
                <dd>{integration.tool}</dd>
              </>
            )}
          </dl>
          {event.status === "failed" && <p>{t("Действие не выполнено.")}</p>}
          {event.status === "interrupted" && <p>{t("Действие прервано.")}</p>}
        </div>
      ) : event.kind === "command" ? (
        <TerminalOutput
          event={event}
          working={working}
          interrupted={interrupted}
        />
      ) : event.kind === "edit" ? (
        <div className="file-change-preview">
          <div className="command-output-heading">{event.filePath ?? t("Изменения файла")}</div>
          <pre>
            {(event.detail ?? "").split("\n").map((line, lineIndex) => (
              <span
                className={
                  line.startsWith("+") ? "diff-added" : line.startsWith("-") ? "diff-removed" : ""
                }
                key={lineIndex}
              >
                {line}
                {"\n"}
              </span>
            ))}
          </pre>
        </div>
      ) : (
        event.detail && <div className="event-detail">{event.detail}</div>
      )}
    </details>
  );
});
function TerminalOutput({
  event,
  working,
  interrupted,
}: {
  event: AgentEvent;
  working: boolean;
  interrupted: boolean;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const output = event.output || event.detail || "";
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  async function copyResult() {
    try {
      await navigator.clipboard.writeText(output);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }
  const status = working
    ? t("Выполняется…")
    : event.status === "interrupted" || (interrupted && event.status === "running")
      ? t("Прервано")
      : event.exitCode !== undefined
        ? t("Код {{value0}}", { value0: event.exitCode })
        : event.status === "failed"
          ? t("Не выполнено")
          : t("Завершено");
  return (
    <div className="command-output">
      <div className="terminal-toolbar">
        <span className="terminal-label">
          <TerminalIcon />
          {t("Команда")}
        </span>
        <span className="terminal-status">{status}</span>
        <button
          type="button"
          className="terminal-copy"
          disabled={!output}
          onClick={() => void copyResult()}
          data-tooltip={copyState === "copied" ? t("Результат скопирован") : t("Скопировать результат")}
          aria-label={t("Скопировать результат")}
        >
          {copyState === "copied" ? <span aria-hidden="true">✓</span> : <CopyResultIcon />}
        </button>
      </div>
      <div className="terminal-body">
        {event.command && (
          <pre className="command-line">
            <span className="terminal-prompt" aria-hidden="true">
              &gt;{" "}
            </span>
            {event.command}
          </pre>
        )}
        <pre className="terminal-result">
          {output || (working ? t("Ожидание вывода…") : t("Вывод отсутствует."))}
        </pre>
      </div>
      <div className="terminal-copy-feedback" role={copyState === "error" ? "alert" : "status"}>
        {copyState === "error"
          ? t("Не удалось скопировать результат")
          : copyState === "copied"
            ? t("Результат скопирован")
            : ""}
      </div>
    </div>
  );
}

function EventIcon({ kind }: { kind: AgentEvent["kind"] }) {
  return (
    <svg className={`event-icon ${kind}`} viewBox="0 0 18 18" aria-hidden="true">
      {kind === "tool" ? (
        <>
          <circle cx="7" cy="7" r="4" />
          <path d="m10 10 5 5M5 7h4M7 5v4" />
        </>
      ) : kind === "command" ? (
        <>
          <rect x="2.5" y="3" width="13" height="12" rx="2" />
          <path d="m6 7 2 2-2 2m4 0h3" />
        </>
      ) : kind === "edit" ? (
        <>
          <path d="m3 13 1.5 2L14.8 4.7a1.6 1.6 0 0 0-2.3-2.3L3 12z" />
          <path d="M3 16h12" />
        </>
      ) : kind === "compaction" ? (
        <>
          <path d="M2 5h5V2m9 3h-5V2M2 13h5v3m9-3h-5v3" />
          <path d="m3 3 4 4m8-4-4 4m-8 8 4-4m8 4-4-4" />
        </>
      ) : (
        <>
          <circle cx="9" cy="9" r="6.5" />
          <path d="M9 5.5V9l2.5 1.5" />
        </>
      )}
    </svg>
  );
}
