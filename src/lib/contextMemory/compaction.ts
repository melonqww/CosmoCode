import { t } from "../../i18n";
import { memoryMessages } from "./messages";
import { activeMemoryEntries, type TaskMemory } from "../taskMemory";
import {
  countLocalPrompt,
  countLocalText,
  stopLocalChat,
  streamLocalChat,
  toInferenceMessages,
  type InferenceMessage,
} from "../localInference";

import type { MemorySource, MemoryVersion } from "./types";
import { validateSummary, buildDeterministicSummary, preserveSummaryAnchors } from "./summary";
import { summaryInstruction } from "./instructions";
import {prepareAudioMessages} from "../audio/attachments";

function pruneOldToolTrace(message: MemorySource,trace=toInferenceMessages([message])): string {
  const pruned = trace.map((entry) => {
    if (entry.role !== "tool" || typeof entry.content !== "string") return entry;
    if (entry.content.length <= 420) return entry;
    const head = entry.content.slice(0, 220).trim();
    return {
      ...entry,
      content: `${head}\n… [tool output truncated for compaction: ${entry.content.length} chars]`,
    };
  });
  return JSON.stringify(pruned);
}

export async function compactMemory(options: {
  requestId: string;
  model: string;
  compactionModel?: string;
  compactionLimit?: number;
  timeoutMs?: number;
  allowDeterministicFallback?: boolean;
  referenceMessages?: InferenceMessage[];
  limit: number;
  maxPromptTokens?: number;
  systemPrompt: string;
  previous: MemorySource[];
  historyStart: number;
  summary: string;
  current: InferenceMessage[];
  interrupted?: { answer: string; reasoning: string };
  taskMemory?: TaskMemory;
  currentSourceIds?: string[];
  previousSourceMessageIds?: string[];
  previousVersion?: MemoryVersion;
  previousVersionId?: string;
  canceled: () => boolean;
  onProgress?: (detail: string) => void;
}): Promise<MemoryVersion> {
  const { requestId, model, limit, previous, current } = options;
  const summaryModel = options.compactionModel?.trim() || model;
  const summaryLimit = options.compactionLimit && options.compactionLimit > 0 ? options.compactionLimit : limit;
  const isApiSummary = summaryModel.startsWith("api:");
  const callTimeoutMs = options.timeoutMs ?? (isApiSummary ? 60_000 : 90_000);
  const allowFallback = options.allowDeterministicFallback === true;
  if (
    !Number.isInteger(options.historyStart) ||
    options.historyStart < 0 ||
    options.historyStart > previous.length
  )
    throw new Error(t("Некорректная граница рабочей истории. Исходная переписка сохранена."));
  if (options.previousVersion && options.previousVersion.historyStart !== options.historyStart)
    throw new Error(t("Версия памяти не соответствует истории. Исходная переписка сохранена."));
  const sourceId = (message: MemorySource, index: number) => message.id ?? "message-" + index;
  const activeEntries = activeMemoryEntries(options.taskMemory);
  const protectedEntries = activeEntries.filter((entry) =>
    ["constraint", "requirement"].includes(entry.kind),
  );
  const knownSources = new Set([
    ...previous.map(sourceId),
    ...(options.currentSourceIds ?? []),
    ...(options.previousVersion?.sourceMessageIds ?? []),
    ...(options.previousSourceMessageIds ?? []),
  ]);
  if (
    options.taskMemory?.entries.some(
      (entry) => !entry.supersededBy && !knownSources.has(entry.sourceMessageId),
    )
  )
    throw new Error(t("Не удалось сохранить происхождение важных условий. Исходная память сохранена."));
  if (options.previousVersion && options.previousVersion.summary !== options.summary)
    throw new Error(t("Сводка не соответствует версии памяти. Исходная переписка сохранена."));
  const replaced = new Set(
    options.taskMemory?.entries.filter((entry) => entry.supersededBy).map((entry) => entry.sourceMessageId) ??
      [],
  );
  const safeSummary = (text: string) => {
    if (!text) return "";
    const parsed = JSON.parse(validateSummary(text)) as Record<string, string | string[]>;
    // Revised requirements must not return through an old semantic snapshot.
    const obsolete =
      options.taskMemory?.entries
        .filter((entry) => replaced.has(entry.sourceMessageId) || !activeEntries.includes(entry))
        .map((entry) => entry.quote) ?? [];
    for (const key of ["requirements", "decisions"]) {
      parsed[key] = (parsed[key] as string[]).filter((value) => !obsolete.some((quote) => value === quote));
    }
    return JSON.stringify(parsed);
  };
  const maximum = options.maxPromptTokens ?? Math.floor(limit * 0.7);
  // Size memory from actual available space, including the always-retained instructions.
  const target = Math.min(Math.floor(limit * 0.45), Math.floor(maximum * 0.8));
  let cut = Math.max(options.historyStart, previous.length - 4);
  let retained = memoryMessages(options.systemPrompt, "", previous, cut, current, options.taskMemory, options.referenceMessages);
  let recentTokens = (await countLocalPrompt(model, retained,true,requestId)).tokens;
  // Preserve the latest exchange where possible, and always the current user message.
  while (recentTokens > Math.min(target * 0.65, maximum * 0.65) && cut < previous.length) {
    cut += 1;
    retained = memoryMessages(options.systemPrompt, "", previous, cut, current, options.taskMemory, options.referenceMessages);
    recentTokens = (await countLocalPrompt(model, retained,true,requestId)).tokens;
  }
  if (cut === options.historyStart && cut < previous.length - 2) {
    cut = previous.length - 2;
    retained = memoryMessages(options.systemPrompt, "", previous, cut, current, options.taskMemory, options.referenceMessages);
    recentTokens = (await countLocalPrompt(model, retained,true,requestId)).tokens;
  }
  const hasAttachments = current.some(
    (m) => (m.images?.length ?? 0) > 0 || !!m.audios?.length || !!m.videos?.length || (m.content?.includes("[Attached") ?? false),
  );
  const currentChars = current.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  if (
    cut === options.historyStart &&
    !options.summary &&
    !options.interrupted?.reasoning &&
    !options.interrupted?.answer
  ) {
    if (!hasAttachments && currentChars < 1200) {
      throw new Error(
        t(
          "Для этого чата не хватает размера контекста ({{limit}}): системные инструкции, память и инструменты занимают почти всё окно, и для ответа не остаётся места. Увеличьте контекст этой модели или выберите модель с большим окном.",
          { limit: limit.toLocaleString() },
        ),
      );
    }
    if (hasAttachments) {
      throw new Error(
        t(
          "Запрос с вложением не помещается в выбранный контекст ({{limit}}), а старой истории для сжатия ещё нет. Увеличьте контекст или сократите вложение.",
          { limit: limit.toLocaleString() },
        ),
      );
    }
    throw new Error(
      t(
        "Запрос не помещается в выбранный контекст ({{limit}}), а старой истории для сжатия ещё нет. Увеличьте контекст или сократите текст запроса.",
        { limit: limit.toLocaleString() },
      ),
    );
  }
  if (recentTokens + 512 >= maximum) {
    throw new Error(
      hasAttachments
        ? t("Текущий запрос с вложением и правила проекта занимают почти весь контекст. История сохранена — увеличьте контекст или сократите вложение.")
        : t("Последние сообщения и инструкции проекта занимают почти весь контекст. История сохранена — увеличьте контекст или сократите запрос."),
    );
  }
  // Keep summary budget focused so local models don't spend minutes generating bloated JSON.
  const availableSummary = maximum - recentTokens - 512;
  const maxSummaryBudget = isApiSummary ? 2048 : 1536;
  const minSummaryBudget = isApiSummary ? 1024 : 768;
  const budget = Math.min(maxSummaryBudget, Math.max(minSummaryBudget, target - recentTokens - 256), availableSummary);
  if (budget < 512)
    throw new Error(
      hasAttachments
        ? t("После загрузки инструкций и вложения в контексте не остаётся места для сжатия истории. Увеличьте контекст или сократите вложение.")
        : t("После загрузки инструкций и текущего запроса в контексте не остаётся места для сжатия истории. Увеличьте контекст или сократите запрос."),
    );
  const old = previous.slice(options.historyStart, cut);
  type SourceRecord = {
    id: string;
    role: string;
    text: string;
    note?: string;
    attachments?: { name: string; type: string }[];
    images?: string[];
  };
  const records: SourceRecord[] = [];
  for(const [index,message]of old.entries()){
    if(options.canceled())throw new Error(t("Генерация остановлена"));
    // Summary JSON must contain the actual transcript, never raw base64 or just
    // an audio filename. Use local ASR even when the summarizer accepts audio.
    const trace=await prepareAudioMessages(toInferenceMessages([message]).map(m=>({...m,videos:undefined,content:m.content+(m.videos?.length?"\nPreviously attached video, not analyzed in compaction.":"")})),summaryModel,requestId+":audio-summary:"+index,null);
    const prepared = trace[0];
    records.push({
      id: message.id ?? "message-" + (options.historyStart + index),
      role: message.role,
      text: message.toolTrace?.length
        ? pruneOldToolTrace(message,trace)
        : (prepared?.content ?? message.text),
      images: prepared?.images,
      ...(replaced.has(sourceId(message, options.historyStart + index))
        ? {
            note: "This request was superseded by an edited request. Its conditions no longer apply; completed actions remain historical facts.",
          }
        : {}),
      attachments: message.attachments?.map((attachment) => ({
        name: attachment.name,
        type: attachment.type,
      })),
    });
  }
  if (options.interrupted?.answer)
    records.push({
      id: "interrupted-answer",
      role: "assistant",
      text: options.interrupted.answer,
      note: "Interrupted answer, not completed work.",
    });
  if (options.interrupted?.reasoning)
    records.push({
      id: "interrupted-reasoning",
      role: "assistant",
      text: options.interrupted.reasoning,
      note: "Draft reasoning. Its assumptions are not verified facts; keep useful progress and uncertainties separately.",
    });
  const maxSource = Math.min(Math.floor(summaryLimit * 0.25), isApiSummary ? 32000 : 10000);
  const serializable = (record: SourceRecord) => ({
    id: record.id,
    role: record.role,
    text: record.text,
    note: record.note,
    attachments: record.attachments,
  });
  const pieces: SourceRecord[] = [];
  const splitRecord = async (record: SourceRecord): Promise<void> => {
    if (options.canceled()) throw new Error("Генерация остановлена");
    const size =
      (await countLocalText(summaryModel, JSON.stringify(serializable(record)))).tokens +
      (record.images?.length ?? 0) * 4096;
    if (size <= maxSource) {
      pieces.push(record);
      return;
    }
    if (record.text.length < 2)
      throw new Error(t("Вложение слишком велико для сводки в выбранном окне. Исходные данные сохранены."));
    let middle = Math.floor(record.text.length / 2);
    const previousChar = record.text.charCodeAt(middle - 1);
    if (previousChar >= 0xd800 && previousChar <= 0xdbff) middle += 1;
    if (middle >= record.text.length) throw new Error(t("Не удалось разделить источник для сжатия."));
    await splitRecord({
      ...record,
      text: record.text.slice(0, middle),
      note: (record.note ?? "") + " Part of the original message.",
    });
    await splitRecord({
      ...record,
      text: record.text.slice(middle),
      images: undefined,
      note: (record.note ?? "") + " Continuation of the original message.",
    });
  };
  for (const record of records) await splitRecord(record);
  const groups: SourceRecord[][] = [];
  let group: SourceRecord[] = [];
  let groupSize = 0;
  for (const record of pieces) {
    const size =
      (await countLocalText(summaryModel, JSON.stringify(serializable(record)))).tokens +
      (record.images?.length ?? 0) * 4096;
    if (group.length && groupSize + size > maxSource) {
      groups.push(group);
      group = [];
      groupSize = 0;
    }
    group.push(record);
    groupSize += size;
  }
  if (group.length) groups.push(group);
  if (!groups.length) groups.push([]); // Recompress existing memory without inventing history.
  let candidate = safeSummary(options.summary);
  let generationCalls = 0;
  let usedFallback = false;
  // Two attempts per node, with at most one subdivision: 2*(1+2)=6 calls per group.
  const maximumCalls = groups.length * 6;
  const callsPerGroup = new Map<string, number>();

  async function summarizeGroup(sourceGroup: SourceRecord[], label: string, depth = 0): Promise<void> {
    const payload = {
      previous_memory: candidate ? JSON.parse(candidate) : null,
      old_messages: sourceGroup.map(serializable),
    };
    const images = sourceGroup.flatMap((record) => record.images ?? []);
    let correction = "";
    let lastReason = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (options.canceled()) throw new Error("Генерация остановлена");
      options.onProgress?.(
        attempt
          ? t("Сводка {{label}}: исправление {{attempt}}/1…{{reason}}", {
              label,
              attempt,
              reason: lastReason ? " " + lastReason : "",
            })
          : t("Сводка {{label}}: сохранение ключевых сведений…{{reason}}", {
              label,
              reason: lastReason ? " " + lastReason : "",
            }),
      );
      const sourceMessages: InferenceMessage[] = [
        {
          role: "system",
          content:
            summaryInstruction +
            `\nKeep the summary within ${budget} tokens; leave room to close the JSON.\n` +
            correction +
            "\nKeep previous task conditions as historical information, not current requirements. Current direct constraints are supplied separately:\n" +
            JSON.stringify(
              activeEntries.map(({ sourceMessageId, quote, scope, taskId }) => ({
                sourceMessageId,
                quote,
                scope,
                taskId,
              })),
            ),
        },
        { role: "user", content: JSON.stringify(payload), ...(images.length ? { images } : {}) },
      ];
      if ((await countLocalPrompt(summaryModel, sourceMessages, false,requestId)).tokens + budget + 512 >= summaryLimit)
        throw new Error(
          t("Источник сводки не помещается без обрезания. Исходная память сохранена; увеличьте окно."),
        );
      if (options.canceled()) throw new Error("Генерация остановлена");
      const rootLabel = label.split(".")[0];
      const groupCalls = (callsPerGroup.get(rootLabel) ?? 0) + 1;
      if (groupCalls > 6 || generationCalls >= maximumCalls)
        throw new Error(
          t("Не удалось подготовить завершённую сводку этой части истории. Исходная переписка и память сохранены."),
        );
      callsPerGroup.set(rootLabel, groupCalls);
      generationCalls++;
      const callRequestId = `${requestId}:compact:${generationCalls}`;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let result: Awaited<ReturnType<typeof streamLocalChat>>;
      try {
        result = await Promise.race([
          streamLocalChat(
            callRequestId,
            summaryModel,
            sourceMessages,
            summaryLimit,
            budget,
            () => {},
            "Минимальное",
            "compaction",
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              void stopLocalChat(callRequestId).catch(() => {});
              reject(new Error(t("Превышено время ожидания сжатия контекста.")));
            }, callTimeoutMs);
          }),
        ]);
      } catch (err) {
        if (options.canceled()) throw new Error("Генерация остановлена");
        lastReason = timedOut
          ? t("Модель не успела завершить сводку за отведённое время.")
          : err instanceof Error
            ? err.message
            : t("Ошибка вызова модели сжатия.");
        if (timedOut) break;
        continue;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (options.canceled()) throw new Error("Генерация остановлена");
      if (!result.done) {
        lastReason = t("Сводка достигла лимита генерации.");
        correction =
          "Shorten wording and repetition. Complete all eight JSON fields within the token budget.";
        continue;
      }
      let summary: string;
      try {
        summary = validateSummary(result.content);
      } catch {
        lastReason =
          result.doneReason === "length"
            ? t("Сводка достигла лимита генерации.")
            : t("Модель вернула незавершённую или неверно оформленную сводку.");
        correction =
          "Shorten the wording and return only complete JSON with all eight fields within the budget.";
        continue;
      }

      if ((await countLocalText(summaryModel, summary)).tokens > budget) {
        lastReason = t("Сводка превышает бюджет памяти.");
        correction = "Remove repetitions and long wording while preserving mandatory requirements.";
        continue;
      }
      // Only format and token budget are checked; compaction does not fact-check history.
      candidate = safeSummary(summary);
      return;
    }
    // At most one subdivision so compaction never spirals into 14+ sequential local calls.
    if (depth < 1 && sourceGroup.length) {
      let left: SourceRecord[], right: SourceRecord[];
      if (sourceGroup.length > 1) {
        const middle = Math.ceil(sourceGroup.length / 2);
        left = sourceGroup.slice(0, middle);
        right = sourceGroup.slice(middle);
      } else {
        const record = sourceGroup[0];
        let middle = Math.floor(record.text.length / 2);
        if (record.text.length < 2048) {
          if (allowFallback) {
            usedFallback = true;
            options.onProgress?.(t("Сводка {{label}}: применяю быстрое локальное сокращение…", { label }));
            candidate = safeSummary(
              buildDeterministicSummary({
                previousSummary: candidate,
                sourceGroup,
                activeEntries,
                maxChars: Math.max(1200, budget * 3),
              }),
            );
            return;
          }
          throw new Error(
            t("Не удалось сформировать сводку {{label}}: {{reason}} Исходный контекст и переписка сохранены.", {
              label,
              reason: lastReason,
            }),
          );
        }
        if (record.text.charCodeAt(middle - 1) >= 0xd800 && record.text.charCodeAt(middle - 1) <= 0xdbff)
          middle++;
        left = [
          {
            ...record,
            text: record.text.slice(0, middle),
            note: (record.note ?? "") + " First part of the original message.",
          },
        ];
        right = [
          {
            ...record,
            text: record.text.slice(middle),
            images: undefined,
            note: (record.note ?? "") + " Continuation of the original message.",
          },
        ];
      }
      options.onProgress?.(
        t("Сводка {{label}}: разделяю источник на меньшие части для сохранения важных сведений…", { label }),
      );
      await summarizeGroup(left, label + ".1", depth + 1);
      await summarizeGroup(right, label + ".2", depth + 1);
      return;
    }
    if (allowFallback) {
      usedFallback = true;
      options.onProgress?.(t("Сводка {{label}}: применяю быстрое локальное сокращение…", { label }));
      candidate = safeSummary(
        buildDeterministicSummary({
          previousSummary: candidate,
          sourceGroup,
          activeEntries,
          maxChars: Math.max(1200, budget * 3),
        }),
      );
      return;
    }
    throw new Error(
      t("Не удалось сформировать сводку {{label}}: {{reason}} Исходный контекст и переписка сохранены.", {
        label,
        reason: lastReason,
      }),
    );
  }
  for (let index = 0; index < groups.length; index++)
    await summarizeGroup(groups[index], `${index + 1}/${groups.length}`);
  candidate = preserveSummaryAnchors(candidate, options.taskMemory?.intent?.task?.goal ?? options.taskMemory?.currentGoal?.text, protectedEntries.map(entry => entry.quote));
  const summaryTokens = (await countLocalText(model, candidate)).tokens;
  const retainedTokens = (
    await countLocalPrompt(
      model,
      memoryMessages(options.systemPrompt, candidate, previous, cut, current, options.taskMemory, options.referenceMessages),
      true,requestId,
    )
  ).tokens;
  if (retainedTokens >= maximum)
    throw new Error(
      t("Сводка со свежими сообщениями не оставляет достаточно места. Исходная память сохранена."),
    );
  const deltaMessageIds = old.map((message, index) => sourceId(message, options.historyStart + index));
  const sourceMessageIds = [
    ...new Set([
      ...(options.previousVersion?.sourceMessageIds ?? []),
      ...(options.previousSourceMessageIds ?? []),
      ...deltaMessageIds,
    ]),
  ];

  return {
    deltaMessageIds,
    sourceMessageIds,
    coverageEnd: cut,
    protectedEntryIds: protectedEntries.map((entry) => entry.id),
    generationCalls,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    model,
    compactionModel: summaryModel !== model ? summaryModel : undefined,
    usedFallback: usedFallback || undefined,
    summary: candidate,
    historyStart: cut,
    previousVersionId: options.previousVersionId,
    summaryTokens,
    retainedTokens,
  };
}
