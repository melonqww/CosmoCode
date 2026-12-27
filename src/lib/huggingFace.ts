import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { LocalModel } from "./localInference";
import familyDefinitions from "./modelFamilies.json";

export type HfVariant = { quant: string; files: string[]; bytes: number | null; complete: boolean };
export type HfModel = {
  id: string;
  name: string;
  family: string;
  billions: number;
  variants: HfVariant[];
  task: string;
  downloads: number;
  gated: boolean;
  license?: string;
  censorship?: string;
  format?: string;
  languages?: string[];
  localTag?: string;
  speechFiles?: string[];
  libraryId?: string;
  imageCompanionBytes?: number;
  imageRecipeVerified?: boolean;
  imageCompanionsRequired?: boolean;
};
export type HfQuery = {
  search: string;
  families: string[];
  quants: string[];
  maxParameters: number | null;
  maxBytes: number | null;
  sort: string;
  task: string;
  censorship: string;
  language: string;
  compatibleOnly?: boolean;
  limit: number;
  excludeRepos: string[];
};
export type HfPage = { items: HfModel[]; nextCursor: string | null; scanned: number; stale: boolean; partialErrors?: number };
const pageRequests = new Map<string, Promise<HfPage>>();
const cacheKey = "cosmocode.hf-pages.cache.v4";
type SavedPage = { key: string; at: number; page: HfPage };
let savedPages: SavedPage[] = [];
try {
  const stored = JSON.parse(localStorage.getItem(cacheKey) ?? "[]");
  if (Array.isArray(stored))
    savedPages = stored
      .filter(
        (item) =>
          typeof item?.key === "string" &&
          Array.isArray(item?.page?.items) &&
          Date.now() - item.at < 7 * 86400000,
      )
      .slice(0, 8);
} catch {
  /* Cache is disposable. */
}
function pageKey(query: HfQuery, cursor: string | null) {
  return JSON.stringify({ ...query, cursor });
}
function cachedPage(query: HfQuery, cursor: string | null) {
  return savedPages.find((item) => item.key === pageKey(query, cursor));
}
function requestPage(query: HfQuery, cursor: string | null) {
  const payload = { ...query, cursor },
    key = JSON.stringify(payload);
  const cached = cachedPage(query, cursor);
  if (cached && Date.now() - cached.at < 300000) return Promise.resolve(cached.page);
  const existing = pageRequests.get(key);
  if (existing) return existing;
  const request = invoke<HfPage>("hf_catalog", { query: payload })
    .then((page) => {
      if (page.partialErrors) return page; // Retrying an incomplete page must reach the provider.
      savedPages = [{ key, at: Date.now(), page }, ...savedPages.filter((item) => item.key !== key)].slice(
        0,
        8,
      );
      try {
        const value = JSON.stringify(savedPages);
        if (value.length < 3000000) localStorage.setItem(cacheKey, value);
      } catch {
        /* Cache quota must not block the catalog. */
      }
      return page;
    })
    .finally(() => pageRequests.delete(key));
  pageRequests.set(key, request);
  return request;
}
export function warmModelCatalog(pageSize = 12) {
  const query: HfQuery = {
    search: "",
    families: [],
    quants: [],
    maxParameters: null,
    maxBytes: null,
    sort: "popular",
    task: "",
    censorship: "",
    language: "",
    compatibleOnly: false,
    limit: pageSize,
    excludeRepos: [],
  };
  void requestPage(query, null).catch(() => {
    /* Opening the catalog provides retry and errors. */
  });
}
export const hfFamilies = [...familyDefinitions.map((family) => family.name), "Другие"];
type HfFacets = { families: string[]; quants: string[]; at: number };
const facetRequests = new Map<string, Promise<HfFacets>>();
const facetCache = new Map<string, { data: HfFacets; at: number }>();
export function useHfFacets(task: string, enabled: boolean) {
  const [state, setState] = useState<{ task: string; data: HfFacets | null; loading: boolean }>({
    task: "",
    data: null,
    loading: false,
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setState({ task, data: null, loading: true });
    const cached = facetCache.get(task);
    let request =
      cached && Date.now() - cached.at < 3600000 ? Promise.resolve(cached.data) : facetRequests.get(task);
    if (!request) {
      request = invoke<HfFacets>("hf_catalog_facets", { task })
        .then((data) => {
          facetCache.set(task, { data, at: Date.now() });
          return data;
        })
        .finally(() => facetRequests.delete(task));
      facetRequests.set(task, request);
    }
    void request
      .then((data) => {
        if (alive) setState({ task, data, loading: false });
      })
      .catch(() => {
        if (alive) setState({ task, data: null, loading: false });
      });
    return () => {
      alive = false;
    };
  }, [task, enabled]);
  return state.task === task ? state : { task, data: null, loading: enabled };
}
export const hfQuants = [
  "IQ1_S",
  "IQ1_M",
  "IQ2_XXS",
  "IQ2_XS",
  "IQ2_S",
  "IQ2_M",
  "Q2_K",
  "IQ3_XXS",
  "IQ3_XS",
  "IQ3_S",
  "IQ3_M",
  "Q3_K_S",
  "Q3_K_M",
  "Q3_K_L",
  "IQ4_XS",
  "IQ4_NL",
  "Q4_0",
  "Q4_1",
  "Q4_K_S",
  "Q4_K_M",
  "Q5_0",
  "Q5_1",
  "Q5_K_S",
  "Q5_K_M",
  "Q6_K",
  "Q8_0",
  "BF16",
  "F16",
  "F32",
  "UD-IQ1_S",
  "UD-IQ2_XXS",
  "UD-IQ2_M",
  "UD-IQ3_XXS",
  "UD-Q2_K_XL",
  "UD-Q3_K_XL",
  "UD-Q4_K_XL",
  "UD-Q5_K_XL",
  "UD-Q6_K_XL",
  "UD-Q8_K_XL",
  "TQ1_0",
  "TQ2_0",
];
export function hfRepo(tag: string): string | null {
  return tag.match(/^(?:hf\.co|huggingface\.co)\/([^/:]+\/[^/:]+)(?::[^/]+)?$/i)?.[1] ?? null;
}
export function localHfModels(models: LocalModel[]): HfModel[] {
  return models.map((model) => {
    const id = hfRepo(model.name);
    const quant = model.details?.quantization_level || model.name.split(":")[1] || "Не указан";
    const billions = Number(
      model.details?.parameter_size?.match(/([\d.]+)\s*B/i)?.[1] ??
        model.name.match(/(?:[:_-])(\d+(?:\.\d+)?)b/i)?.[1] ??
        0,
    );
    const censorship = /(?:^|[^a-z])(?:uncensored|abliterated|unfiltered)(?:$|[^a-z])/i.test(model.name)
      ? "uncensored"
      : /(?:^|[^a-z])(?:censored|moderated)(?:$|[^a-z])/i.test(model.name)
        ? "censored"
        : "unknown";
    return {
      id: id ?? "local:" + model.name,
      name: model.displayName??id?.split("/")[1]?.replace(/-gguf$/i, "") ?? model.name,
      family: /deepseek/i.test(model.name) ? "DeepSeek" : familyForLocal(model.details?.family ?? model.name),
      billions,
      variants: [{ quant, files: [], bytes: model.size ?? null, complete: true }],
      task: model.capabilities?.includes("image-generation") ? "text-to-image" : model.capabilities?.includes("audio-generation") ? "text-to-audio" : "",
      downloads: 0,
      gated: false,
      censorship,
      localTag: model.name,
    };
  });
}
function familyForLocal(name: string) {
  return (
    familyDefinitions.find((family) => family.aliases.some((alias) => name.toLowerCase().includes(alias)))
      ?.name ?? "Другие"
  );
}

type CatalogPageEntry = HfPage & {
  buffer?: HfModel[];
  upstreamCursor?: string | null;
};

async function collectFilteredPage(
  query: HfQuery,
  startCursor: string | null,
  hasMoreUpstream: boolean,
  startBuffer: HfModel[],
  clientFilter: (model: HfModel) => boolean,
): Promise<CatalogPageEntry> {
  const target = Math.max(1, query.limit);
  const fetchQuery: HfQuery = {
    ...query,
    limit: Math.min(48, Math.max(target * 2, 24)),
  };
  const matched: HfModel[] = [];
  const seen = new Set<string>();
  const pushUnique = (items: HfModel[]) => {
    for (const item of items) {
      if (seen.has(item.id)) continue;
      if (!clientFilter(item)) continue;
      seen.add(item.id);
      matched.push(item);
    }
  };
  pushUnique(startBuffer);

  let cursor = startCursor;
  let canFetch = hasMoreUpstream;
  let scanned = 0;
  let stale = false;
  let partialErrors = 0;
  let batches = 0;
  while (matched.length < target && canFetch && batches < 6) {
    const raw = await requestPage(fetchQuery, cursor);
    batches += 1;
    scanned += raw.scanned;
    stale = stale || raw.stale;
    partialErrors += raw.partialErrors ?? 0;
    pushUnique(raw.items);
    cursor = raw.nextCursor;
    canFetch = cursor !== null;
  }

  const items = matched.slice(0, target);
  const buffer = matched.slice(target);
  return {
    items,
    buffer,
    upstreamCursor: cursor,
    nextCursor: buffer.length > 0 || cursor !== null ? cursor ?? "__buffer__" : null,
    scanned,
    stale,
    partialErrors,
  };
}

export function useHfCatalog(
  query: HfQuery,
  enabled: boolean,
  clientFilter?: (model: HfModel) => boolean,
  filterKey = "",
) {
  const queryKey = JSON.stringify(query);
  const key = `${queryKey}|${filterKey}`;
  const filterRef = useRef(clientFilter);
  filterRef.current = clientFilter;
  const generation = useRef(0);
  const retryIndex = useRef(0);
  const [state, setState] = useState<{
    key: string;
    pages: CatalogPageEntry[];
    index: number;
    loading: boolean;
    error: string;
  }>({ key: "", pages: [], index: 0, loading: false, error: "" });
  useEffect(() => {
    const run = ++generation.current;
    if (!enabled) return;
    retryIndex.current = 0;
    const parsedQuery = JSON.parse(queryKey) as HfQuery;
    const activeFilter = filterRef.current;
    const cached = activeFilter ? undefined : cachedPage(parsedQuery, null);
    setState({
      key,
      pages: cached ? [{ ...cached.page, stale: Date.now() - cached.at > 300000 }] : [],
      index: 0,
      loading: !cached,
      error: "",
    });
    const timer = window.setTimeout(
      () => {
        const loader = activeFilter
          ? collectFilteredPage(parsedQuery, null, true, [], activeFilter)
          : requestPage(parsedQuery, null);
        void loader
          .then((page) => {
            if (generation.current === run) {
              setState({ key, pages: [page], index: 0, loading: false, error: "" });
              if (!activeFilter) void prefetch(page, parsedQuery, key, run);
            }
          })
          .catch((error) => {
            if (generation.current === run)
              setState((current) => ({ ...current, key, loading: false, error: String(error) }));
          });
      },
      query.search ? 180 : 0,
    );
    return () => {
      generation.current++;
      window.clearTimeout(timer);
    };
  }, [key, queryKey, enabled]);
  async function prefetch(first: CatalogPageEntry, parsedQuery: HfQuery, serialized: string, run: number) {
    let cursor = first.nextCursor;
    try {
      for (let index = 1; index < 3 && cursor && generation.current === run; index++) {
        const page = await requestPage(parsedQuery, cursor);
        if (generation.current !== run) return;
        setState((current) =>
          current.key === serialized && current.pages.length === index
            ? { ...current, pages: [...current.pages, page] }
            : current,
        );
        cursor = page.nextCursor;
      }
    } catch {
      /* Keep available pages; an explicit next-page request still reports errors. */
    }
  }
  const current = state.key === key ? state : { key, pages: [], index: 0, loading: enabled, error: "" };
  async function goTo(index: number, reload = false) {
    if (current.loading || index < 0) return;
    if (index < current.pages.length && !reload) {
      setState((state) => ({ ...state, index, error: "" }));
      return;
    }
    const prev = index > 0 ? current.pages[index - 1] : undefined;
    const activeFilter = filterRef.current;
    if (index > 0 && !prev?.nextCursor) return;
    retryIndex.current = index;
    const run = ++generation.current;
    setState((state) => ({ ...state, loading: true, error: "" }));
    try {
      const page: CatalogPageEntry = activeFilter
        ? await collectFilteredPage(
            query,
            index === 0 ? null : (prev?.upstreamCursor ?? null),
            index === 0 ? true : prev?.upstreamCursor !== null,
            index === 0 ? [] : (prev?.buffer ?? []),
            activeFilter,
          )
        : await requestPage(query, index === 0 ? null : (prev?.nextCursor ?? null));
      if (generation.current === run) {
        setState((state) => ({
          key,
          pages: [...state.pages.slice(0, index), page],
          index,
          loading: false,
          error: "",
        }));
        if (index === 0 && !activeFilter) void prefetch(page, query, key, run);
      }
    } catch (error) {
      if (generation.current === run)
        setState((state) => ({ ...state, loading: false, error: String(error) }));
    }
  }
  return {
    ...current,
    page: current.pages[current.index],
    goTo,
    retry: () => goTo(retryIndex.current, true),
  };
}

const filesCache = new Map<string, { at: number; model: HfModel }>();
const pending = new Map<string, Promise<HfModel>>();
const fileReaders = new Map<string, Set<() => boolean>>();
let active = 0;
const queue: (() => void)[] = [];
async function modelFiles(id: string, wanted: () => boolean): Promise<HfModel> {
  const cached = filesCache.get(id);
  if (cached && Date.now() - cached.at < 600000) return cached.model;
  const readers = fileReaders.get(id) ?? new Set<() => boolean>();
  readers.add(wanted);
  fileReaders.set(id, readers);
  const existing = pending.get(id);
  if (existing) return existing;
  const request = (async () => {
    if (active >= 3) await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      if (![...readers].some((reader) => reader())) throw "cancelled";
      const model = await invoke<HfModel>("hf_model_files", { id });
      if (filesCache.size >= 100) filesCache.delete(filesCache.keys().next().value!);
      filesCache.set(id, { at: Date.now(), model });
      return model;
    } finally {
      active--;
      queue.shift()?.();
      pending.delete(id);
      fileReaders.delete(id);
    }
  })();
  pending.set(id, request);
  return request;
}
export function useHfFiles(model: HfModel) {
  const [state, setState] = useState<{ id: string; model: HfModel | null; error: string }>({
    id: "",
    model: null,
    error: "",
  });
  const needsFiles = !model.localTag && model.variants.some((variant) => variant.bytes === null);
  useEffect(() => {
    let alive = true;
    if (!needsFiles) return;
    void modelFiles(model.id, () => alive)
      .then((fresh) => {
        if (alive) setState({ id: model.id, model: fresh, error: "" });
      })
      .catch((error) => {
        if (alive) setState({ id: model.id, model: null, error: String(error) });
      });
    return () => {
      alive = false;
    };
  }, [model.id, needsFiles]);
  return {
    model: state.id === model.id && state.model ? state.model : model,
    error: state.id === model.id ? state.error : "",
    loading: needsFiles && state.id !== model.id,
  };
}
