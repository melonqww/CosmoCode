import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import type { AgentEvent } from "./chatLifecycle";
import type { ToolApproval, ToolCatalog, ToolPolicy } from "./agentTools";
export function modelLinkLimit(model: string, parameterSize?: string): number {
  const size =
    parameterSize?.match(/(\d+(?:\.\d+)?)\s*b/i) ?? model.match(/(?:^|[:/_-])(\d+(?:\.\d+)?)b(?:$|[:/_-])/i);
  const billions = size ? Number(size[1]) : 0;
  return billions >= 27 ? 15 : billions > 4 ? 10 : 5;
}
const PAGE_CHARS = 12000;
export type LinkedPage = {
  requestedUrl: string;
  url: string;
  title: string;
  text: string;
  status: "read" | "failed" | "skipped" | "pending";
  truncated?: boolean;
  error?: string;
};
export function extractMessageLinks(text: string): string[] {
  const urls = new Set<string>();
  let fence = "";
  const prose = text
    .split("\n")
    .filter((line) => {
      const marker = line.trim().match(/^(```|~~~)/)?.[1];
      if (marker) {
        fence = fence === marker ? "" : fence || marker;
        return false;
      }
      return !fence && !/^(?: {4}|\t)/.test(line);
    })
    .join("\n")
    .replace(/`[^`\n]*`/g, "");
  for (const match of prose.matchAll(/(?:https?:\/\/|www\.)[^\s<>"`]+/gi)) {
    let value = match[0].replace(/[.,;:!?\]}»”]+$/g, "");
    while (value.endsWith(")") && (value.match(/\)/g)?.length ?? 0) > (value.match(/\(/g)?.length ?? 0))
      value = value.slice(0, -1);
    try {
      const url = new URL(/^www\./i.test(value) ? "https://" + value : value);
      if (!["http:", "https:"].includes(url.protocol) || url.href.length > 2048) continue;
      urls.add(url.href);
    } catch {
      /* Not a usable web address. */
    }
  }
  return [...urls];
}
export async function readMessageLinks(options: {
  text: string;
  urls?: string[];
  contextLimit?: number;
  maxLinks: number;
  requestId: string;
  catalog: ToolCatalog;
  canceled: () => boolean;
  approve: (request: ToolApproval) => Promise<boolean>;
  onActivity: (event: AgentEvent) => void;
  onPages: (pages: LinkedPage[]) => void;
}) {
  const urls = options.urls ?? extractMessageLinks(options.text),
    pages: LinkedPage[] = [];
  const available = options.catalog.tools.some(
    (tool) => (tool as { function?: { name?: string } })?.function?.name === "read_web_page",
  );
  const count = Math.max(1, Math.min(urls.length, options.maxLinks));
  // Keep room for the conversation and answer; larger contexts can carry richer sources.
  const totalChars = Math.min(
    count * PAGE_CHARS,
    96000,
    Math.max(24000, Math.floor((options.contextLimit ?? 32000) * 1.5)),
  );
  let remaining = totalChars;
  const terms = options.text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  const excerpt = (text: string, budget: number) => {
    if (text.length <= budget) return text;
    const chunks = text.match(/[\s\S]{1,1200}/g) ?? [];
    const ranked = chunks
      .map((value, index) => ({
        value,
        index,
        score: terms.reduce((sum, term) => sum + (value.toLowerCase().includes(term) ? 1 : 0), 0),
      }))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    if (!ranked[0]?.score) return text.slice(0, budget);
    const first = chunks[0]!;
    const selected = [{ value: first, index: 0, score: 0 }];
    let used = first.length;
    for (const chunk of ranked) {
      if (chunk.index === 0 || used + chunk.value.length + 40 > budget) continue;
      selected.push(chunk);
      used += chunk.value.length + 40;
    }
    return selected
      .sort((a, b) => a.index - b.index)
      .map((chunk) => "[Фрагмент " + (chunk.index + 1) + "]\n" + chunk.value)
      .join("\n…\n")
      .slice(0, budget);
  };
  for (const [index, url] of urls.entries()) {
    if (options.canceled()) throw Error("Генерация остановлена");
    const page: LinkedPage = {
      requestedUrl: url,
      url,
      title: new URL(url).hostname,
      text: "",
      status: "skipped",
    };
    if (index >= options.maxLinks || remaining <= 0 || !available) {
      page.error = !available
        ? t("Инструмент чтения страниц недоступен.")
        : index >= options.maxLinks
          ? t("Лимит этой модели: {{count}} ссылок на сообщение.", { count: options.maxLinks })
          : t("Достигнут лимит текста страниц.");
      pages.push(page);
      options.onPages([...pages]);
      continue;
    }
    const event: AgentEvent = {
      id: crypto.randomUUID(),
      kind: "tool",
      title: "Чтение ссылки из сообщения",
      detail: url,
      status: "running",
      startedAt: Date.now(),
    };
    options.onActivity(event);
    try {
      const args = { url };
      const policy = await invoke<ToolPolicy>("agent_tool_policy", {
        requestId: options.requestId,
        name: "read_web_page",
        args,
      });
      if (options.canceled()) throw Error("Генерация остановлена");
      const approved = policy.requiresApproval
        ? await options.approve({
            name: "read_web_page",
            args,
            reason: policy.reason,
            paths: policy.paths,
            outsidePaths: policy.outsidePaths,
          })
        : false;
      if (options.canceled()) throw Error("Генерация остановлена");
      if (policy.requiresApproval && !approved) throw Error(t("Пользователь отказал в чтении страницы."));
      const result = await invoke<Record<string, unknown>>("execute_agent_tool", {
        requestId: options.requestId,
        name: "read_web_page",
        args,
        approved,
        approvedPaths: approved ? policy.paths : [],
      });
      if (result.error != null || result.isError)
        throw Error(String(result.error ?? t("Не удалось прочитать страницу.")));
      if (typeof result.text !== "string" || !result.text.trim())
        throw Error(t("На странице нет извлечённого текста."));
      const finalUrl = typeof result.url === "string" ? new URL(result.url) : new URL(url);
      if (!["http:", "https:"].includes(finalUrl.protocol)) throw Error(t("Недопустимый адрес источника."));
      page.url = finalUrl.href;
      page.title = typeof result.title === "string" ? result.title.slice(0, 200) : finalUrl.hostname;
      const pagesLeft = Math.max(1, count - index);
      const pageBudget = Math.min(PAGE_CHARS, Math.floor(remaining / pagesLeft));
      page.text = excerpt(result.text, pageBudget);
      page.truncated = Boolean(result.truncated) || page.text.length < result.text.length;
      page.status = "read";
      remaining -= page.text.length;
      event.sources = [{ url: page.url, title: page.title }];
      event.status = "completed";
      event.detail =
        page.title +
        "\n" +
        page.url +
        "\n" +
        t("Прочитано {{count}} символов", { count: page.text.length }) +
        (page.truncated ? t(" · текст сокращён") : "");
    } catch (reason) {
      page.status = "failed";
      page.error = String(reason);
      event.status = options.canceled() ? "interrupted" : "failed";
      event.detail = url + "\n" + page.error;
    }
    event.finishedAt = Date.now();
    pages.push(page);
    options.onPages([...pages]);
    options.onActivity(event);
    if (options.canceled()) throw Error("Генерация остановлена");
  }
  return pages;
}

export function detachMessageLinks(text: string): { text: string; urls: string[] } {
  const urls = extractMessageLinks(text);
  let fence = "";
  const lines = text.split("\n");
  const kept = lines.filter((line) => {
    const marker = line.trim().match(/^(```|~~~)/)?.[1];
    if (marker) {
      fence = fence === marker ? "" : fence || marker;
      return true;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) return true;
    // Only a line containing one bare URL becomes an attachment. Prose and code keep their URLs.
    return !/^(?:https?:\/\/|www\.)[^\s<>"`]+$/i.test(line.trim()) || !extractMessageLinks(line).length;
  });
  return { text: kept.join("\n"), urls };
}
