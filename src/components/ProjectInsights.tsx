import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, locale } from "../i18n";
import type { ContextBreakdown } from "../lib/contextBreakdown";
import {
  summarizeTokens,
  summarizeCost,
  summarizeCostBreakdown,
  summarizeCompactionCost,
  formatCost,
  averageTokenSpeed,
  lastGenerationRecords,
  type TokenUsage,
} from "../lib/tokenUsage";

type UsageChat = {
  messages: { id?: string; role: string; text?: string; preview?: string; unloaded?: boolean }[];
  tokenUsage?: TokenUsage[];
  contextUsed?: number;
  contextLimit?: number;
  contextEstimated?: boolean;
  effectiveContext?: number;
  contextSummary?: string;
  taskMemory?: unknown;
  contextBreakdown?: ContextBreakdown;
};
export function buildContextBreakdown(chat: UsageChat | null, limit: number) {
  const safeLimit = Math.max(1, limit || 32000);
  const measured = chat?.contextBreakdown;
  if (!measured) return null;
  const { system, memory, messages } = measured;
  const records = (chat?.tokenUsage ?? []).filter(record => record.requestId === measured.requestId);
  const last = records.reduce<TokenUsage | undefined>((a, b) => !a || b.startedAt >= a.startedAt ? b : a, undefined);
  const output = last?.status === "completed" ? Math.max(0, last.outputTokens ?? 0) : 0;
  const totalUsed = system + memory + messages + output;
  const free = Math.max(0, safeLimit - totalUsed);
  return { limit: safeLimit, totalUsed, system, memory, messages: messages + output, free, estimated: true };
}
export function ProjectTokensPanel({
  chat,
  subagentChats = [],
  limit,
  isApiModel = false,
  budgetLimitUSD,
  onBudgetLimitChange,
}: {
  chat: UsageChat | null;
  subagentChats?: UsageChat[];
  limit: number;
  isApiModel?: boolean;
  budgetLimitUSD?: number | null;
  onBudgetLimitChange?: (limit: number | null) => void;
}) {
  const [budgetDraft, setBudgetDraft] = useState(() =>
    typeof budgetLimitUSD === "number" && budgetLimitUSD > 0 ? String(budgetLimitUSD) : "",
  );
  useEffect(() => {
    setBudgetDraft(typeof budgetLimitUSD === "number" && budgetLimitUSD > 0 ? String(budgetLimitUSD) : "");
  }, [budgetLimitUSD]);
  const records = chat?.tokenUsage ?? [],
    subagentRecords = subagentChats.flatMap((c) => c.tokenUsage ?? []),
    allRecords = [...records, ...subagentRecords],
    latestReply = chat?.messages
      .slice()
      .reverse()
      .find((message) => message.role === "assistant"),
    generation = lastGenerationRecords(records, latestReply?.id),
    known = records.filter((r) => r.inputTokens !== null || r.outputTokens !== null),
    sum = summarizeTokens(generation),
    combinedTokens = summarizeTokens(allRecords),
    number = (n: number) => n.toLocaleString(locale()),
    generationSpeed = averageTokenSpeed(generation),
    lastCost = summarizeCost(generation),
    totalCost = summarizeCost(allRecords),
    subagentsCost = summarizeCost(subagentRecords),
    costBreakdown = summarizeCostBreakdown(allRecords),
    compactionCost = summarizeCompactionCost(allRecords),
    hasApiUsage = isApiModel || totalCost.value !== null || compactionCost !== null,
    rate = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1 }) + " " + t("ток/с");
  const ctx = buildContextBreakdown(chat, limit);
  const pct = (n: number) => Math.min(100, Math.round((n / (ctx?.limit ?? 1)) * 100));
  return (
    <section className="token-history">
      <div className="context-breakdown">
        <div className="context-breakdown-head">
          <h3>{t("Состав контекста")}</h3>
          <span>
            {ctx ? `≈ ${number(ctx.totalUsed)} / ${number(ctx.limit)} (${pct(ctx.totalUsed)}%)` : "—"}
          </span>
        </div>
        {ctx ? <><div className="context-breakdown-bar" role="img" aria-label={t("Состав контекста")}>
          {ctx.system > 0 && (
            <span
              className="ctx-seg-system"
              style={{ width: `${Math.max(1, (ctx.system / ctx.limit) * 100)}%` }}
            />
          )}
          {ctx.memory > 0 && (
            <span
              className="ctx-seg-memory"
              style={{ width: `${Math.max(1, (ctx.memory / ctx.limit) * 100)}%` }}
            />
          )}
          {ctx.messages > 0 && (
            <span
              className="ctx-seg-messages"
              style={{ width: `${Math.max(1, (ctx.messages / ctx.limit) * 100)}%` }}
            />
          )}
        </div>
        <div className="context-breakdown-legend">
          <div>
            <i className="ctx-seg-system" />
            <span>{t("Инструкции и инструменты")}</span>
            <b>≈ {number(ctx.system)}</b>
          </div>
          <div>
            <i className="ctx-seg-memory" />
            <span>{t("Память задачи и сводка")}</span>
            <b>≈ {number(ctx.memory)}</b>
          </div>
          <div>
            <i className="ctx-seg-messages" />
            <span>{t("Переписка")}</span>
            <b>≈ {number(ctx.messages)}</b>
          </div>
          <div>
            <i className="ctx-seg-free" />
            <span>{t("Свободно в окне")}</span>
            <b>≈ {number(ctx.free)}</b>
          </div>
        </div><p className="insight-help">{t("Оценка последнего запроса; вложения и особенности токенизатора могут влиять на точность.")}</p></> : <p className="insight-help">{t("Состав появится после следующего запроса.")}</p>}
      </div>
      {!known.length ? (
        <p className="insight-help">{t("Счётчики ещё не получены.")}</p>
      ) : (
        <>
          <div className="token-total">
            <div>
              <span>{t("Входные токены")}</span>
              <strong>{sum.inputKnown ? number(sum.input) : "—"}</strong>
            </div>
            <div>
              <span>{t("Выходные токены")}</span>
              <strong>{sum.outputKnown ? number(sum.output) : "—"}</strong>
            </div>
            {!isApiModel && <div>
              <span>{t("Скорость генерации")}</span>
              <strong>{generationSpeed === null ? "—" : rate(generationSpeed)}</strong>
            </div>}
          </div>
          {subagentRecords.length > 0 && (
            <div className="token-total">
              <div>
                <span>{t("Всего с субагентами (вход)")}</span>
                <strong>{combinedTokens.inputKnown ? number(combinedTokens.input) : "—"}</strong>
              </div>
              <div>
                <span>{t("Всего с субагентами (выход)")}</span>
                <strong>{combinedTokens.outputKnown ? number(combinedTokens.output) : "—"}</strong>
              </div>
            </div>
          )}
          {hasApiUsage && (
            <div className="token-total token-cost-total">
              <div>
                <span>{t("Стоимость последнего запроса")}</span>
                <strong>{formatCost(lastCost, locale())}</strong>
              </div>
              <div>
                <span>{subagentRecords.length > 0 ? t("Всего в чате (с субагентами)") : t("За всё время в чате")}</span>
                <strong>{formatCost(totalCost, locale())}</strong>
              </div>
              {subagentRecords.length > 0 && subagentsCost.value !== null && (
                <div>
                  <span>{t("Расход субагентов")}</span>
                  <strong>{formatCost(subagentsCost, locale())}</strong>
                </div>
              )}
              {compactionCost && (
                <div>
                  <span>{t("Стоимость сжатия контекста")}</span>
                  <strong>{formatCost(compactionCost, locale())}</strong>
                </div>
              )}
              {costBreakdown.confirmed !== null && (
                <div>
                  <span>{t("Подтверждено провайдером")}</span>
                  <strong>{formatCost({ value: costBreakdown.confirmed, allConfirmed: true }, locale())}</strong>
                </div>
              )}
              {costBreakdown.estimated !== null && costBreakdown.confirmed !== null && (
                <div>
                  <span>{t("Расчётная часть")}</span>
                  <strong>{formatCost({ value: costBreakdown.estimated, allConfirmed: false }, locale())}</strong>
                </div>
              )}
            </div>
          )}
          <h3>{t("История")}</h3>
          <ol>
            {known
              .slice()
              .reverse()
              .map((record) => (
                <li key={record.id}>
                  <div>
                    <strong>{record.model}</strong>
                    <time>
                      {new Date(record.startedAt).toLocaleString(locale(), {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    <small>
                      {t(
                        (
                          {
                            chat: "Ответ",
                            finalization: "Финальный ответ",
                            compaction: "Сжатие контекста",
                            validation: "Проверка",
                            plan_progress: "План",
                          } as Record<string, string>
                        )[record.purpose] ?? "Запрос модели",
                      )}
                    </small>
                  </div>
                  <div>
                    {record.inputTokens !== null && (
                      <span>
                        {t("Вход")} <b>{number(record.inputTokens)}</b>
                      </span>
                    )}
                    {record.outputTokens !== null && (
                      <span>
                        {t("Выход")} <b>{number(record.outputTokens)}</b>
                      </span>
                    )}
                    {!isApiModel && averageTokenSpeed([record]) !== null && (
                      <small>{rate(averageTokenSpeed([record])!)}</small>
                    )}
                    {(record.source === "api" || record.model.startsWith("api:")) &&
                      (typeof record.confirmedCostUSD === "number" && Number.isFinite(record.confirmedCostUSD) && record.confirmedCostUSD >= 0 ? (
                        <small>
                          {formatCost({ value: record.confirmedCostUSD, allConfirmed: true }, locale())} ·{" "}
                          {t("подтверждено")}
                        </small>
                      ) : typeof record.estimatedCostUSD === "number" &&
                        Number.isFinite(record.estimatedCostUSD) &&
                        record.estimatedCostUSD >= 0 ? (
                        <small>{formatCost({ value: record.estimatedCostUSD, allConfirmed: false }, locale())}</small>
                      ) : null)}
                  </div>
                </li>
              ))}
          </ol>
        </>
      )}
      {hasApiUsage && onBudgetLimitChange && (
        <div className="token-budget-row">
          <label>
            <span>{t("Лимит расходов API на чат (USD)")}</span>
            <input
              type="number"
              min={0}
              step={0.1}
              placeholder={t("Без лимита")}
              value={budgetDraft}
              onChange={(e) => {
                setBudgetDraft(e.target.value);
                const raw = e.target.value.trim();
                if (!raw) {
                  onBudgetLimitChange(null);
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed > 0) {
                  onBudgetLimitChange(Math.round(parsed * 1000) / 1000);
                }
              }}
            />
          </label>
          <small>
            {t("При достижении лимита приложение остановится и спросит, продолжать ли платные запросы.")}
          </small>
        </div>
      )}
      {records.some((r) => r.status === "running") && (
        <p role="status" className="insight-help">
          {t("Модель работает…")}
        </p>
      )}
    </section>
  );
}

type GitFile = { path: string; status: string; oldPath?: string };
type GitTreeNode = {
  name: string;
  path: string;
  isDir: boolean;
  file?: GitFile;
  children: GitTreeNode[];
  leafPaths: string[];
};
function buildGitTree(files: GitFile[]): GitTreeNode[] {
  const root: GitTreeNode = { name: "", path: "", isDir: true, children: [], leafPaths: [] };
  for (const file of files) {
    const parts = file.path.replace(/\\/g, "/").split("/").filter(Boolean);
    let node = root;
    let prefix = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      prefix = prefix ? `${prefix}/${part}` : part;
      const isLast = i === parts.length - 1;
      if (isLast) {
        node.children.push({
          name: part,
          path: file.path,
          isDir: false,
          file,
          children: [],
          leafPaths: [file.path],
        });
      } else {
        let dir = node.children.find((c) => c.isDir && c.name === part);
        if (!dir) {
          dir = { name: part, path: prefix, isDir: true, children: [], leafPaths: [] };
          node.children.push(dir);
        }
        node = dir;
      }
    }
  }
  function finalize(node: GitTreeNode): string[] {
    node.children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
    const leaves: string[] = [];
    for (const child of node.children) {
      if (child.isDir) leaves.push(...finalize(child));
      else leaves.push(child.path);
    }
    node.leafPaths = leaves;
    return leaves;
  }
  finalize(root);
  return root.children;
}
function formatGitStatus(raw: string): { code: string; cls: string; label: string } {
  const s = raw.trim();
  if (s === "??") return { code: "U", cls: "git-st-new", label: t("Новый файл") };
  if (s.includes("D")) return { code: "D", cls: "git-st-del", label: t("Удалён") };
  if (s.includes("A")) return { code: "A", cls: "git-st-new", label: t("Добавлен") };
  if (s.includes("R")) return { code: "R", cls: "git-st-ren", label: t("Переименован") };
  return { code: "M", cls: "git-st-mod", label: t("Изменён") };
}
type GitCommit = { hash: string; subject: string; author: string; date: string };
type GitAction = {
  id: string;
  at: number;
  kind: string;
  actor: string;
  hash: string;
  url?: string;
  branch?: string;
  verified?: boolean;
  count?: number;
  requestId?: string;
};
type GitState = {
  repository: boolean;
  canInitialize?: boolean;
  fileCount?: number;
  gitAvailable?: boolean;
  error?: string;
  branch?: string;
  head?: string;
  remote?: string;
  files?: GitFile[];
  commits?: GitCommit[];
  actions?: GitAction[];
};
type CommitPreview = { previewId: string; fingerprint: string; fileCount: number; files: GitFile[] };
type PushPreview = {
  previewId: string;
  url: string;
  branch: string;
  head: string;
  remoteHead: string;
  count: number;
  commits: GitCommit[];
};
export function ProjectGithubPanel({
  root,
  disabled,
  onChanged,
}: {
  root?: string | null;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [state, setState] = useState<GitState | null>(null),
    [tab, setTab] = useState<"changes" | "push" | "history">("changes"),
    [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({}),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [url, setUrl] = useState(""),
    [commit, setCommit] = useState<CommitPreview | null>(null),
    [selectedPaths, setSelectedPaths] = useState<string[]>([]),
    [push, setPush] = useState<PushPreview | null>(null);
  const alive = useRef(true),
    epoch = useRef(0),
    running = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      epoch.current++;
    };
  }, []);
  const call = <T,>(operation: string, args: Record<string, unknown> = {}) =>
    invoke<T>("project_git", { request: { root, operation, ...args } });
  async function load() {
    if (!root) return;
    const id = ++epoch.current;
    try {
      const result = await call<GitState>("status");
      if (!alive.current || id !== epoch.current) return;
      if (typeof result.repository !== "boolean")
        throw Error("Не удалось получить статус Git. Обновите панель.");
      setState(result);
      setUrl((current) => current || result.remote || "");
      if (result.repository && result.files?.length) {
        try {
          const preview = await call<CommitPreview>("preview_commit");
          if (alive.current && id === epoch.current) {
            setCommit(preview);
            setSelectedPaths(preview.files.map((f) => f.path));
          }
        } catch {
          if (alive.current && id === epoch.current) {
            setCommit(null);
            setSelectedPaths([]);
          }
        }
      } else {
        setCommit(null);
        setSelectedPaths([]);
      }
    } catch (reason) {
      if (alive.current && id === epoch.current) setError(String(reason));
    }
  }
  useEffect(() => {
    void load(); /* component is keyed by root */
  }, [root]);
  async function perform(action: () => Promise<void>) {
    if (running.current || disabled || !root) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (reason) {
      if (alive.current) setError(t(String(reason).replace(/^Error:\s*/, "")));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const blocked = disabled || busy;
  if (!root)
    return (
      <section className="project-insight-panel">
        <strong>GitHub</strong>
        <p className="insight-help">{t("Сначала выберите папку проекта во вкладке «Файлы».")}</p>
      </section>
    );
  const changeCount = state?.fileCount ?? state?.files?.length ?? 0;
  return (
    <section className="project-insight-panel git-panel-v2">
      <div className="git-topbar">
        <div className="git-branch-meta">
          <span className="git-branch-pill">{state?.branch || t("Нет ветки")}</span>
          {state?.repository && (
            <span className="git-count-pill">
              {changeCount} {t("измен.")}
            </span>
          )}
        </div>
        <button
          type="button"
          className="git-refresh-btn"
          disabled={blocked}
          onClick={() =>
            void perform(async () => {
              setPush(null);
              await load();
            })
          }
        >
          {t("Обновить")}
        </button>
      </div>
      {error && (
        <p role="alert" className="insight-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="insight-help">
          {notice}
        </p>
      )}
      {disabled && (
        <p className="insight-help">{t("Дождитесь завершения задач проекта перед операциями Git.")}</p>
      )}
      {!state ? (
        error ? null : (
          <p className="insight-help">{t("Загрузка…")}</p>
        )
      ) : !state.repository ? (
        <div className="insight-card">
          <p>{t(state.error ?? "В этой папке нет Git-репозитория.")}</p>
          {state.canInitialize === true && (
            <button
              disabled={blocked}
              onClick={() =>
                void perform(async () => {
                  const result = await call<GitState>("init");
                  if (result.repository !== true)
                    throw Error(result.error ?? "Не удалось получить статус Git. Обновите панель.");
                  if (!alive.current) return;
                  epoch.current++;
                  setState(result);
                  setUrl((current) => current || result.remote || "");
                  onChanged();
                })
              }
            >
              {t("Создать Git-репозиторий")}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="git-subtabs" role="tablist" aria-label="Git">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "changes"}
              className={tab === "changes" ? "active" : ""}
              onClick={() => setTab("changes")}
            >
              {t("Изменения")}
              {changeCount > 0 && <small>{changeCount}</small>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "push"}
              className={tab === "push" ? "active" : ""}
              onClick={() => setTab("push")}
            >
              {t("Отправка")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={tab === "history" ? "active" : ""}
              onClick={() => setTab("history")}
            >
              {t("История")}
            </button>
          </div>
          {tab === "changes" && (
            <div className="git-section">
              {!commit || !commit.files.length ? (
                <p className="insight-help">{t("Нет изменённых файлов.")}</p>
              ) : (
                <>
                  <div className="git-select-toolbar">
                    <span>
                      {t("Выбрано файлов: {{count}}", { count: selectedPaths.length })} /{" "}
                      {commit.files.length}
                    </span>
                    <div>
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => setSelectedPaths(commit.files.map((f) => f.path))}
                      >
                        {t("Выбрать все")}
                      </button>
                      <button type="button" disabled={blocked} onClick={() => setSelectedPaths([])}>
                        {t("Снять все")}
                      </button>
                    </div>
                  </div>
                  <ul className="git-tree-list">
                    {(function renderNodes(nodes: GitTreeNode[], depth: number): React.ReactNode {
                      return nodes.map((node) => {
                        if (node.isDir) {
                          const collapsed = !!collapsedDirs[node.path];
                          const allChecked = node.leafPaths.every((p) => selectedPaths.includes(p));
                          const someChecked =
                            !allChecked && node.leafPaths.some((p) => selectedPaths.includes(p));
                          return (
                            <li key={"dir:" + node.path} className="git-tree-branch">
                              <div className="git-tree-dir" style={{ paddingLeft: depth * 14 }}>
                                <button
                                  type="button"
                                  className="git-tree-toggle"
                                  aria-expanded={!collapsed}
                                  onClick={() => setCollapsedDirs((c) => ({ ...c, [node.path]: !collapsed }))}
                                >
                                  <svg
                                    className={`tree-chevron${collapsed ? "" : " expanded"}`}
                                    viewBox="0 0 16 16"
                                    aria-hidden="true"
                                  >
                                    <path d="m6 4 4 4-4 4" />
                                  </svg>
                                </button>
                                <input
                                  type="checkbox"
                                  checked={allChecked}
                                  ref={(el) => {
                                    if (el) el.indeterminate = someChecked;
                                  }}
                                  disabled={busy}
                                  onChange={() =>
                                    setSelectedPaths((current) =>
                                      allChecked
                                        ? current.filter((p) => !node.leafPaths.includes(p))
                                        : [...new Set([...current, ...node.leafPaths])],
                                    )
                                  }
                                />
                                <svg className="git-folder-icon" viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="M1.5 3.5h4.3l1.4 1.5h7.3v7.5h-13z" />
                                </svg>
                                <span
                                  className="git-tree-name"
                                  onClick={() => setCollapsedDirs((c) => ({ ...c, [node.path]: !collapsed }))}
                                >
                                  {node.name}
                                </span>
                                <small className="git-tree-count">{node.leafPaths.length}</small>
                              </div>
                              {!collapsed && (
                                <ul className="git-tree-list">{renderNodes(node.children, depth + 1)}</ul>
                              )}
                            </li>
                          );
                        }
                        const f = node.file!;
                        const st = formatGitStatus(f.status);
                        const checked = selectedPaths.includes(f.path);
                        return (
                          <li key={f.path}>
                            <label className="git-file-check" style={{ paddingLeft: depth * 14 + 20 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy}
                                onChange={() =>
                                  setSelectedPaths((current) =>
                                    checked ? current.filter((p) => p !== f.path) : [...current, f.path],
                                  )
                                }
                              />
                              <code className={st.cls} title={st.label}>
                                {st.code}
                              </code>
                              <span title={f.path}>{node.name}</span>
                            </label>
                          </li>
                        );
                      });
                    })(buildGitTree(commit.files), 0)}
                  </ul>
                  {commit.fileCount > commit.files.length && (
                    <p className="insight-help">
                      {t("Показаны первые {{shown}} из {{total}} файлов.", {
                        shown: commit.files.length,
                        total: commit.fileCount,
                      })}
                    </p>
                  )}
                  <div className="git-commit-compose">
                    <textarea
                      value={message}
                      maxLength={2000}
                      rows={3}
                      placeholder={t("Сообщение коммита…")}
                      aria-label={t("Сообщение коммита")}
                      onChange={(e) => setMessage(e.target.value)}
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="git-primary-btn"
                      disabled={blocked || !message.trim() || selectedPaths.length === 0}
                      onClick={() =>
                        void perform(async () => {
                          const allSelected =
                            commit.fileCount === commit.files.length &&
                            selectedPaths.length === commit.files.length;
                          const result = await call<{ hash: string }>("commit", {
                            previewId: commit.previewId,
                            fingerprint: commit.fingerprint,
                            message: message.trim(),
                            ...(allSelected ? {} : { paths: selectedPaths }),
                          });
                          setNotice(t("Коммит создан: {{hash}}", { hash: result.hash.slice(0, 8) }));
                          setPush(null);
                          setMessage("");
                          await load();
                          onChanged();
                        })
                      }
                    >
                      {selectedPaths.length === commit.files.length &&
                      commit.fileCount === commit.files.length
                        ? t("Закоммитить все файлы")
                        : t("Закоммитить выбранные ({{count}})", { count: selectedPaths.length })}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          {tab === "push" && (
            <div className="git-section">
              <div className="git-push-form">
                <label>
                  {t("Ссылка на репозиторий")}
                  <input
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value);
                      setPush(null);
                    }}
                    placeholder="https://github.com/owner/repository"
                    disabled={busy}
                    spellCheck={false}
                  />
                </label>
                <p className="insight-help">
                  {t(
                    "Для отправки нужен вход в GitHub через установленный Git Credential Manager или GitHub CLI.",
                  )}
                </p>
                <button
                  type="button"
                  disabled={blocked || !url.trim() || !state.head}
                  onClick={() =>
                    void perform(async () => {
                      setPush(await call<PushPreview>("preview_push", { url }));
                    })
                  }
                >
                  {t("Проверить ссылку и коммиты")}
                </button>
              </div>
              {push && (
                <div className="git-push-preview">
                  <p>
                    <strong>{push.branch}</strong> ·{" "}
                    {t("Коммитов к отправке: {{count}}", { count: push.count })}
                  </p>
                  <p className="insight-help">{push.url}</p>
                  <ul className="git-commit-list">
                    {push.commits.map((c) => (
                      <li key={c.hash}>
                        <code>{c.hash.slice(0, 8)}</code>
                        <span>{c.subject}</span>
                      </li>
                    ))}
                  </ul>
                  {push.count > push.commits.length && (
                    <p className="insight-help">
                      {t("Показаны последние 30 коммитов. Push отправит всю указанную историю.")}
                    </p>
                  )}
                  <button
                    type="button"
                    className="git-primary-btn"
                    disabled={blocked || !push.count}
                    onClick={() =>
                      void perform(async () => {
                        await call("push", { previewId: push.previewId, url: push.url });
                        setNotice(t("Коммиты отправлены на GitHub."));
                        setPush(null);
                        await load();
                        onChanged();
                      })
                    }
                  >
                    {t("Отправить коммиты")}
                  </button>
                </div>
              )}
            </div>
          )}
          {tab === "history" && (
            <div className="git-section">
              {!state.commits?.length ? (
                <p className="insight-help">{t("Коммитов пока нет.")}</p>
              ) : (
                <ul className="git-commit-list">
                  {state.commits.map((c) => {
                    const action = state.actions?.find((a) => a.kind === "commit" && a.hash === c.hash);
                    return (
                      <li key={c.hash}>
                        <code>{c.hash.slice(0, 8)}</code>
                        <div>
                          {c.subject}
                          <small>
                            {c.author} ·{" "}
                            {action
                              ? t(action.actor === "agent" ? "Агент CosmoCode" : "Вы через CosmoCode")
                              : t("Git · источник действия неизвестен")}
                          </small>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!!state.actions?.length && (
                <details className="git-actions-disclosure">
                  <summary>
                    {t("Действия CosmoCode")} ({state.actions.length})
                  </summary>
                  <ul className="git-commit-list">
                    {state.actions.map((a) => (
                      <li key={a.id}>
                        <code>{a.hash?.slice(0, 8)}</code>
                        <div>
                          {t(
                            a.kind === "commit"
                              ? "Коммит"
                              : a.verified
                                ? "Push подтверждён"
                                : "Push не подтверждён",
                          )}{" "}
                          · {t(a.actor === "agent" ? "Агент CosmoCode" : "Вы через CosmoCode")}
                          <small>
                            {new Date(a.at).toLocaleString(locale())}
                            {a.url && (
                              <>
                                {" "}
                                · {a.url} · {a.branch}
                              </>
                            )}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </>
      )}
      {busy && (
        <p role="status" className="insight-help">
          {t("Выполняется операция Git…")}
        </p>
      )}
    </section>
  );
}
