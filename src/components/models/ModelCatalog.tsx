import {VideoCatalogCard} from "./VideoCatalogCard";
import {useVideoCatalog} from "../../lib/video";
import { useTransferActivity } from "../../lib/transferActivity";
import { useLibraryModels, activeLibraryModels } from "../../lib/modelLibrary";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "../../i18n";
import { hfRepo, localHfModels, useHfCatalog, useHfFacets, type HfModel } from "../../lib/huggingFace";
import { HfModelCard } from "./HfModelCard";
import { LocalModelsFolderCard } from "./LocalModelsFolderCard";
import type { ModelSetupState } from "../../lib/modelSetup";
import { DeleteConfirmation } from "../DeleteConfirmation";
import { SnapSlider } from "../ui/SnapSlider";
import { CatalogSelect } from "../ui/CatalogSelect";
import modelLanguages from "../../lib/modelLanguages.json";
import { useWorkspaceValue } from "../../lib/workspaceStorage";
import { useModelSpeeds } from "../../lib/useModelSpeeds";
import {
  estimateCatalogSpeed,
  filterModelVariants,
  hasCompatibleDownload,
  pickDefaultVariant,
} from "../../lib/catalogSpeed";
import "./ModelCatalog.css";
import {AudioCatalogCard} from "./GenerativeAudioCatalog";
import {audioCatalogRows,audioGroupId,audioPackageFits,isNamedAudioSearch,useAudioDownloads,useGenerativeAudioCatalog} from "../../lib/generativeAudioCatalog";

const parameterLimits = [1, 4, 8, 16, 32, 70, 128, 256, 512, 1024, Infinity];
const speedLimits = [0, 5, 10, 20, 30, 50, 80, 120];
type CatalogDisplay = { view: string; pageSize: string };
const defaultDisplay: CatalogDisplay = { view: "list", pageSize: "12" };
function normalizeDisplay(value: CatalogDisplay): CatalogDisplay {
  return {
    view: ["list", "grid", "compact"].includes(value?.view) ? value.view : "list",
    pageSize: ["4", "12", "24", "48"].includes(value?.pageSize) ? value.pageSize : "12",
  };
}
function downloadError(error: string) {
  const messages: Record<string, string> = {
    connection: "Не удалось связаться с локальным движком llama-server. Перезапустите его и попробуйте снова.",
    IMAGE_MODEL_PATH_INVALID: "Папка или файл модели не прошли проверку безопасности. Выберите безопасное расположение модели.",
    hf_network: "Нет соединения с Hugging Face. Проверьте интернет и попробуйте снова.",
    hf_rate_limit: "Hugging Face временно ограничил запросы. Попробуйте немного позже.",
    hf_access: "Эта модель требует доступа в аккаунте Hugging Face.",
    hf_response: "Hugging Face вернул некорректный ответ.",
    hf_no_variant: "Этот вариант GGUF недоступен для автоматической загрузки.",
    incomplete: "Загрузка оборвалась. Нажмите скачать, чтобы продолжить.",
    invalid_response: "Движок вернул некорректный ответ. Попробуйте снова.",
    download_busy: "Дождитесь завершения текущей загрузки или отмените её.",
    model_busy: "Модель занята. Остановите её задачи и попробуйте снова.",
  };
  return messages[error] ? t(messages[error]) : t("Не удалось скачать модель: {{error}}", { error });
}
function SearchSymbol() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}
function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function ViewIcon({ mode }: { mode: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {mode === "grid" ? (
        <>
          <rect x="4" y="4" width="6" height="6" rx="1" />
          <rect x="14" y="4" width="6" height="6" rx="1" />
          <rect x="4" y="14" width="6" height="6" rx="1" />
          <rect x="14" y="14" width="6" height="6" rx="1" />
        </>
      ) : mode === "compact" ? (
        <path d="M4 5h16M4 10h16M4 15h16M4 20h16" />
      ) : (
        <>
          <rect x="4" y="4" width="16" height="6" rx="1" />
          <rect x="4" y="14" width="16" height="6" rx="1" />
        </>
      )}
    </svg>
  );
}
function PageArrow({ back = false }: { back?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={back ? { transform: "rotate(180deg)" } : undefined}
    >
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

export function ModelCatalog({
  setup,
}: {
  setup: ModelSetupState;
}) {
  useTranslation();
  const filterId = useId();
  const [query, setQuery] = useState(""),
    [availability, setAvailability] = useState("all");
  const [sizeIndex, setSizeIndex] = useState(parameterLimits.length - 1),
    [quants, setQuants] = useState<string[]>([]),
    [families, setFamilies] = useState<string[]>([]);
  const [display, setDisplay] = useWorkspaceValue<CatalogDisplay>(
    "cosmocode.model-catalog-display.v1",
    defaultDisplay,
    normalizeDisplay,
  );
  const { view, pageSize } = display;
  function setView(view: string) {
    setDisplay((current) => ({ ...current, view }));
  }
  function setPageSize(pageSize: string) {
    setDisplay((current) => ({ ...current, pageSize }));
  }
  const [diskLimit, setDiskLimit] = useState("all"),
    [sort, setSort] = useState("popular"),
    [task, setTask] = useState(""),
    [censorship, setCensorship] = useState(""),
    [modelLanguage, setModelLanguage] = useState(""),
    [compatibleOnly, setCompatibleOnly] = useState(false),
    [speedIndex, setSpeedIndex] = useState(0);
  const video=useVideoCatalog();
  const videoMode=task==="text-to-video"||(!task&&!!query.trim()&&video.families.some(f=>[f.name,f.repo].some(n=>n.toLowerCase().includes(query.trim().toLowerCase()))));
  const videoRows:HfModel[]=video.families.map(f=>({id:"video-package:"+f.id,name:f.name,family:f.family,billions:f.billions,variants:f.variants.filter(v=>availability==="installed"?v.installed:availability==="available"?!v.installed:availability==="downloading"?false:true).map(v=>({quant:v.quant,files:v.files.map(b=>b.path),bytes:v.bytes,complete:true})),task:"text-to-video",downloads:0,gated:false,format:"GGUF",license:f.license}));
  const audio = useGenerativeAudioCatalog();
  const audioDownloads = useAudioDownloads();
  const audioMode = ["text-to-audio", "text-to-music", "text-to-sound"].includes(task) || (!task && isNamedAudioSearch(query, audio.catalog?.packages ?? []));
  const remoteEnabled = !videoMode && !audioMode && availability !== "installed" && availability !== "downloading";
  const clientPaging = !remoteEnabled;
  const minSpeed = videoMode || task === "text-to-image" || audioMode ? 0 : (speedLimits[speedIndex] ?? 0);
  const packages = audio.catalog?.packages ?? [];
  const audioRows = audioCatalogRows(packages, audio.installed, audio.metadata);
  const matchingAudioPackages = (model: HfModel) => packages.filter(pkg => {
    if (model.id !== "audio-package:" + audioGroupId(pkg) && model.id !== "audio-package:" + pkg.id) return false;
    const installed = audio.installed.some(item => item.displayName === pkg.displayName);
    if (availability === "installed" && !installed) return false;
    if (availability === "available" && installed) return false;
    if (availability === "downloading" && audioDownloads[pkg.id]?.state !== "running") return false;
    return audioPackageFits(pkg, audio.installed, audio.metadata, quants, diskLimit);
  });
  useEffect(() => { if (!audioMode || diskLimit === "all") return; let alive = true; const packages = [...(audio.catalog?.packages ?? [])]; const worker = async () => { while (alive && packages.length) { const pkg = packages.shift()!; try { await audio.inspect(pkg.id); } catch { /* Cards show a retry rather than guessing sizes. */ } } }; void Promise.all([worker(), worker()]); return () => { alive = false; }; }, [audioMode, diskLimit, audio.catalog?.packages, audio.inspect]);
  const [filtersOpen, setFiltersOpen] = useState(false),
    [familySearch, setFamilySearch] = useState(""),
    [quantSearch, setQuantSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ tag: string; name: string } | null>(null),
    [deleteError, setDeleteError] = useState("");
  const [localPaging, setLocalPaging] = useState({ key: "", page: 1 });
  const library = useLibraryModels();
  const speedCache = useModelSpeeds(true);
  const transfers = useTransferActivity();
  const localOnly = availability === "installed" || availability === "downloading";
  const matchesSpeedFilter = (model: HfModel) => {
    if (minSpeed <= 0) return true;
    const variants = filterModelVariants(model, quants, diskLimit, compatibleOnly);
    const chosen = pickDefaultVariant(variants);
    if (chosen) {
      if (!chosen.complete) return false;
      const speed = estimateCatalogSpeed(model, chosen.quant, chosen.bytes, speedCache.data, setup.models);
      return !!speed && speed.value >= minSpeed;
    }
    if (model.localTag) {
      const local = setup.models.find((item) => item.name.toLowerCase() === model.localTag!.toLowerCase());
      const speed = estimateCatalogSpeed(
        model,
        local?.details?.quantization_level ?? model.localTag,
        local?.size ?? null,
        speedCache.data,
        setup.models,
      );
      return !!speed && speed.value >= minSpeed;
    }
    return false;
  };
  const needsRemoteClientFilter = minSpeed > 0 || availability === "available";
  const remoteClientFilter = needsRemoteClientFilter
    ? (model: HfModel) => {
        if (
          availability === "available" &&
          setup.models.some((local) => hfRepo(local.name)?.toLowerCase() === model.id.toLowerCase())
        ) {
          return false;
        }
        if (compatibleOnly && !hasCompatibleDownload(model, quants, diskLimit)) return false;
        return matchesSpeedFilter(model);
      }
    : undefined;
  const remoteFilterKey = needsRemoteClientFilter
    ? JSON.stringify([
        minSpeed,
        availability,
        compatibleOnly,
        diskLimit,
        quants,
        speedCache.data?.device ?? "",
        speedCache.data?.samples.length ?? 0,
      ])
    : "";
  const remote = useHfCatalog(
    {
      search: query,
      families,
      quants,
      maxParameters: Number.isFinite(parameterLimits[sizeIndex]) ? parameterLimits[sizeIndex] : null,
      maxBytes: diskLimit === "all" ? null : Number(diskLimit) * 1024 ** 3,
      sort,
      task,
      censorship,
      language: modelLanguage,
      compatibleOnly,
      limit: Number(pageSize),
      excludeRepos:
        availability === "available"
          ? setup.models.flatMap((model) => {
              const id = hfRepo(model.name);
              return id ? [id] : [];
            })
          : [],
    },
    remoteEnabled,
    remoteClientFilter,
    remoteFilterKey,
  );
  const facets = useHfFacets(task, remoteEnabled);
  const locals = useMemo<HfModel[]>(
    () => [
      ...localHfModels(setup.models.filter(model => !model.name.startsWith("audio-gen:")&&!model.name.startsWith("video-gen:"))),
      ...(availability === "downloading" ? activeLibraryModels() : library).map((model) => ({
        id: model.repo,
        name: model.repo.split("/").pop() ?? model.repo,
        family: model.family || "Другие",
        billions: model.billions || 0,
        variants: [
          { quant: "", files: model.files.map((file) => file.path), bytes: model.bytes, complete: true },
        ],
        task: model.task,
        downloads: 0,
        gated: false,
        format: "Файлы",
        libraryId: model.id,
      })),
    ],
    [setup.models, library, availability, transfers],
  );
  const localKey = JSON.stringify([
    query,
    availability,
    sizeIndex,
    quants,
    families,
    diskLimit,
    sort,
    pageSize,
    censorship,
    compatibleOnly,
    speedIndex,
    task,
  ]);
  const matchesExtraFilters = (model: HfModel) => {
    if (model.id.startsWith("audio-package:")||model.id.startsWith("video-package:")) return true;
    if (compatibleOnly && !hasCompatibleDownload(model, quants, diskLimit)) return false;
    return matchesSpeedFilter(model);
  };
  const rows = (videoMode ? videoRows : audioMode ? audioRows : localOnly ? [...locals, ...audioRows.filter(model => matchingAudioPackages(model).length > 0)] : locals)
    .filter((model) => {
      const group = matchingAudioPackages(model);
      const audioPackage = group[0];
      if (model.id.startsWith("audio-package:") && !audioPackage) return false;
      if (audioMode && !videoMode && !audioPackage) return false;
      if (audioPackage && modelLanguage && modelLanguage !== "unknown") return false;
      if (task === "text-to-image" && model.task !== task) return false;
      if (["text-generation","image-text-to-text"].includes(task) && (model.task === "text-to-image" || !!audioPackage)) return false;
      if (query && ![model.name, model.family, ...(videoMode?[video.families.find(f=>"video-package:"+f.id===model.id)?.repo??""]:[]), ...group.flatMap(pkg => [pkg.repo, pkg.id, pkg.displayName])].some(value => value.toLowerCase().replace(/[_-]/g, " ").includes(query.trim().toLowerCase().replace(/[_-]/g, " ")))) return false;
      if (families.length && !families.includes(model.family)) return false;
      if (censorship && censorship !== (model.censorship ?? "unknown")) return false;
      if (
        !audioPackage && sizeIndex !== parameterLimits.length - 1 &&
        (!model.billions || model.billions > parameterLimits[sizeIndex])
      )
        return false;
      if (
        availability === "downloading" && !audioPackage && !videoMode &&
        !model.libraryId &&
        !setup.downloads.some(
          (job) => job.model === model.localTag && ["running", "pausing", "cancelling"].includes(job.state),
        )
      )
        return false;
      if (
        !model.variants.some(
          (variant) =>
            (!quants.length || quants.includes(variant.quant)) &&
            (diskLimit === "all" || (variant.bytes !== null && variant.bytes <= Number(diskLimit) * 1024 ** 3)),
        )
      )
        return false;
      return matchesExtraFilters(model);
    })
    .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : videoMode ? a.billions-b.billions : b.billions - a.billions));
  if (availability === "downloading" && !audioMode && !videoMode)
    for (const job of setup.downloads) {
      const id = hfRepo(job.model);
      if (
        !id ||
        !["running", "pausing", "cancelling"].includes(job.state) ||
        locals.some((model) => model.localTag === job.model)
      )
        continue;
      const quant = job.model.split(":").slice(-1)[0]!;
      if (
        (query && !id.toLowerCase().includes(query.toLowerCase())) ||
        (quants.length && !quants.includes(quant)) ||
        families.length ||
        sizeIndex !== parameterLimits.length - 1 ||
        diskLimit !== "all"
      )
        continue;
      rows.push({
        id,
        name: id.split("/")[1],
        family: "Другие",
        billions: 0,
        variants: [{ quant, files: [], bytes: job.total || null, complete: true }],
        task: "",
        downloads: 0,
        gated: false,
        localTag: job.model,
      });
    }
  const pageCount = Math.max(1, Math.ceil(rows.length / Number(pageSize)));
  const page = clientPaging
    ? Math.min(localPaging.key === localKey ? localPaging.page : 1, pageCount)
    : remote.index + 1;
  const visibleRows = clientPaging
    ? rows.slice((page - 1) * Number(pageSize), page * Number(pageSize))
    : (remote.page?.items ?? []);
  const filterCount =
    families.length +
    quants.length +
    Number(sizeIndex !== parameterLimits.length - 1) +
    Number(speedIndex !== 0) +
    Number(compatibleOnly) +
    Number(diskLimit !== "all") +
    Number(availability !== "all") +
    Number(task !== "") +
    Number(censorship !== "") +
    Number(modelLanguage !== "");
  const familyOptions = [
    ...new Set([
      ...(clientPaging
        ? (videoMode ? videoRows : audioMode ? audioRows : [...locals, ...audioRows.filter(model => model.localTag)]).map((model) => model.family)
        : [...(facets.data?.families ?? []), ...(remote.page?.items ?? []).map((model) => model.family)]),
      ...families,
    ]),
  ].filter((value) => t(value).toLowerCase().includes(familySearch.toLowerCase()));
  const availableQuants = [
    ...new Set([
      ...(clientPaging
        ? (audioMode ? audioRows : [...locals, ...audioRows.filter(model => model.localTag)]).flatMap((model) => model.variants.map((variant) => variant.quant))
        : [
            ...(facets.data?.quants ?? []),
            ...(remote.page?.items ?? []).flatMap((model) => model.variants.map((variant) => variant.quant)),
          ]),
      ...quants,
    ]),
  ];
  const quantOptions = availableQuants.filter(
    (value) => value && value.toLowerCase().includes(quantSearch.toLowerCase()),
  );
  function changePage(next: number) {
    if (clientPaging) setLocalPaging({ key: localKey, page: next });
    else void remote.goTo(next - 1);
    document.querySelector(".catalog-toolbar")?.scrollIntoView({ block: "start" });
  }
  function changeTask(value:string) {
    setTask(value);setSpeedIndex(0);if(value==="text-to-image"&&sort==="newest")setSort("popular");setFamilies([]);setQuants([]);setFamilySearch("");setQuantSearch("");
    if (!["text-to-video","text-to-audio","text-to-music","text-to-sound","automatic-speech-recognition"].includes(value)) setModelLanguage("");
  }
  function resetFilters() {
    setAvailability("all");
    setSizeIndex(parameterLimits.length - 1);
    setSpeedIndex(0);
    setCompatibleOnly(false);
    setFamilies([]);
    setQuants([]);
    setDiskLimit("all");
    setTask("");
    setCensorship("");
    setModelLanguage("");
    setFamilySearch("");
    setQuantSearch("");
  }
  async function remove() {
    if (!deleteTarget) return;
    const error = await setup.remove(deleteTarget.tag);
    if (error) setDeleteError(downloadError(error));
    else setDeleteTarget(null);
  }
  return (
    <div className={`model-catalog catalog-view-${view}`}>
      <div className="catalog-toolbar">
        <label className="catalog-search">
          <SearchSymbol />
          <input
            type="search"
            aria-label={t("Поиск моделей")}
            placeholder={t("Название, автор или репозиторий Hugging Face")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <LocalModelsFolderCard onRefresh={() => setup.refresh(true)} refreshing={setup.loading} />
        <button
          type="button"
          className="catalog-filter-toggle"
          aria-expanded={filtersOpen}
          aria-controls={filterId}
          data-tooltip={t("Фильтры моделей")}
          onClick={() => setFiltersOpen((value) => !value)}
        >
          {t("Фильтры")}
          {filterCount > 0 && <span>{filterCount}</span>}
        </button>
      </div>
      <div className="catalog-layout">
        <div className="catalog-results">
          <div className="catalog-controls">
            <CatalogSelect label={t("Model category")} value={audioMode && !task ? "text-to-audio" : task} onChange={changeTask} options={[{value:"",label:t("Текст и мультимодальные")},{value:"text-to-image",label:t("Генерация изображений")},{value:"text-to-audio",label:t("Генерация звуков")},{value:"text-to-video",label:t("Video generation")},...(!["","text-to-image","text-to-audio","text-to-music","text-to-sound","text-to-video"].includes(task)?[{value:task,label:t("Other models")}]:[])]}/>
            <div className="catalog-control-sort">
              <CatalogSelect
                label={t("Сортировка моделей")}
                value={sort}
                onChange={setSort}
                options={[
                  { value: "popular", label: (task==="text-to-image"||videoMode)?t("Curated order"):t("По популярности") },
                  ...(task==="text-to-image"?[]:[{ value: "newest", label: t("Сначала новые") }]),
                  { value: "name", label: t("По названию") },
                ]}
              />
            </div>
            <div className="catalog-control-count">
              <span>{t("На странице")}</span>
              <CatalogSelect
                label={t("Моделей на странице")}
                value={pageSize}
                onChange={setPageSize}
                options={["4", "12", "24", "48"].map((value) => ({ value, label: value }))}
              />
            </div>
            <div className="catalog-view-switch" role="group" aria-label={t("Вид карточек")}>
              {["list", "grid", "compact"].map((mode) => (
                <button
                  type="button"
                  key={mode}
                  aria-label={t(mode === "list" ? "Список" : mode === "grid" ? "Плитка" : "Компактно")}
                  aria-pressed={view === mode}
                  data-tooltip={t(mode === "list" ? "Список" : mode === "grid" ? "Плитка" : "Компактно")}
                  onClick={() => setView(mode)}
                >
                  <ViewIcon mode={mode} />
                </button>
              ))}
            </div>
          </div>
          {clientPaging && (
            <p className="catalog-local-count" role="status">
              {t("Найдено моделей: {{count}}", { count: rows.length })}
            </p>
          )}
          {audioMode && audio.error && <p className="catalog-error" role="alert">{audio.error}</p>}
          {setup.error && (
            <p className="catalog-error" role="alert">
              {downloadError(setup.error)}
            </p>
          )}
          {remoteEnabled && remote.error && (
            <p className="catalog-error" role="alert">
              {downloadError(remote.error)}{" "}
              <button type="button" className="catalog-inline-action" onClick={() => void remote.retry()}>
                {t("Повторить")}
              </button>
            </p>
          )}
          {remoteEnabled && remote.page?.stale && (
            <p className="catalog-download-note" role="status">
              {t("Показана сохранённая копия каталога. Нет соединения с Hugging Face.")}
            </p>
          )}
          {remoteEnabled && !!remote.page?.partialErrors && (
            <p className="catalog-download-note" role="status">
              {t("Часть моделей не удалось проверить. Показаны доступные результаты.")} {" "}
              <button type="button" className="catalog-inline-action" onClick={() => void remote.goTo(remote.index, true)}>{t("Повторить")}</button>
            </p>
          )}
          {remoteEnabled && remote.loading && (
            <p className="catalog-loading" role="status">
              {t("Загружаем каталог Hugging Face…")}
            </p>
          )}
          <div className="catalog-card-list" aria-busy={remoteEnabled && remote.loading}>
            {visibleRows.map((model) => model.id.startsWith("video-package:") ? (()=>{const family=video.families.find(f=>"video-package:"+f.id===model.id)!;return <VideoCatalogCard key={model.id} family={family} variants={family.variants.filter(v=>model.variants.some(m=>m.quant===v.quant)&&(!quants.length||quants.includes(v.quant))&&(diskLimit==="all"||v.bytes<=Number(diskLimit)*1024**3))} runtimeReady={video.runtimeReady} onChanged={async()=>{await video.refresh();await setup.refresh(true)}}/>})() : model.id.startsWith("audio-package:") ? <AudioCatalogCard key={model.id} packages={matchingAudioPackages(model)} installedModels={audio.installed} onPreview={audio.inspect} onChanged={audio.refresh} runtimeReady={audio.catalog?.runtimeReady}/> : (
              <HfModelCard
                key={model.libraryId ?? model.localTag ?? model.id}
                entry={model}
                setup={setup}
                quants={quants}
                diskLimit={diskLimit}
                compatibleOnly={compatibleOnly}
                speedData={speedCache.data}
                onDelete={(tag, name) => {
                  setDeleteError("");
                  setDeleteTarget({ tag, name });
                }}
              />
            ))}
          </div>
          {visibleRows.length === 0 && (clientPaging || (!remote.loading && !remote.error && !remote.page?.partialErrors)) && (
            <div className="catalog-empty">
              <SearchSymbol />
              <h2>{t("Модели не найдены")}</h2>
              <p>
                {t(
                  remoteEnabled && remote.page?.nextCursor
                    ? "В этой части каталога нет совпадений. Продолжите поиск на следующей странице."
                    : "Попробуйте другое название или измените фильтры.",
                )}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  resetFilters();
                }}
              >
                {t("Сбросить поиск и фильтры")}
              </button>
            </div>
          )}
          {(clientPaging ? rows.length > 0 : remote.pages.length > 0) && (
            <nav className="catalog-pagination" aria-label={t("Страницы моделей")}>
              <button
                type="button"
                disabled={page === 1 || (remoteEnabled && remote.loading)}
                onClick={() => changePage(page - 1)}
                aria-label={t("Предыдущая страница")}
                className="catalog-page-arrow"
              >
                <PageArrow back />
              </button>
              {Array.from({ length: clientPaging ? pageCount : remote.pages.length }, (_, index) => index + 1)
                .filter(
                  (number) =>
                    number === 1 || Math.abs(number - page) <= 2 || (clientPaging && number === pageCount),
                )
                .map((number, index, array) => (
                  <span key={number}>
                    {index > 0 && number - array[index - 1] > 1 && (
                      <span className="catalog-page-gap">…</span>
                    )}
                    <button
                      type="button"
                      aria-current={page === number ? "page" : undefined}
                      disabled={remoteEnabled && remote.loading}
                      aria-label={t("Страница {{page}}", { page: number })}
                      onClick={() => changePage(number)}
                    >
                      {number}
                    </button>
                  </span>
                ))}
              <button
                type="button"
                disabled={
                  clientPaging
                    ? page === pageCount
                    : remote.loading || (!remote.page?.nextCursor && remote.index === remote.pages.length - 1)
                }
                onClick={() => changePage(page + 1)}
                aria-label={t("Следующая страница")}
                className="catalog-page-arrow"
              >
                <PageArrow />
              </button>
            </nav>
          )}
        </div>
        <aside
          id={filterId}
          className={`catalog-filters ${filtersOpen ? "is-open" : ""}`}
          aria-label={t("Фильтры моделей")}
        >
          <div className="catalog-filters-heading">
            <h2>{t("Фильтры")}</h2>
            <button
              type="button"
              disabled={!filterCount}
              data-tooltip={t("Сбросить поиск и фильтры")}
              onClick={resetFilters}
            >
              {t("Сбросить")}
            </button>
          </div>
          <fieldset>
            <legend>{t("Наличие")}</legend>
            {(["all", "installed", "available", "downloading"] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name={`${filterId}-availability`}
                  value={value}
                  checked={availability === value}
                  onChange={() => {
                    setAvailability(value);
                    if (value === "installed" || value === "downloading") {
                      setModelLanguage("");
                    }
                  }}
                />
                <span>
                  {t(
                    value === "all"
                      ? "Все модели"
                      : value === "installed"
                        ? "Установленные"
                        : value === "downloading"
                          ? "Загружаются"
                          : "Для загрузки",
                  )}
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="catalog-switch-fieldset">
            <label className="catalog-switch-label">
              <span>{t("Только совместимые")}</span>
              <input
                type="checkbox"
                checked={compatibleOnly}
                onChange={(event) => setCompatibleOnly(event.target.checked)}
              />
            </label>
            <p>{t("Убирает несовместимые модели, закрытые репозитории и неподходящие кванты.")}</p>
          </fieldset>
          {!localOnly && (
            <fieldset>
              <legend>{t("Тип задачи")}</legend>
              <CatalogSelect
                label={t("Тип задачи")}
                value={audioMode && !task ? "text-to-audio" : task}
                onChange={changeTask}
                options={[
                  { value: "", label: t("Текст и мультимодальные") },
                  { value: "text-generation", label: t("Текст") },
                  { value: "image-text-to-text", label: t("Текст и изображения") },
                  { value: "text-to-image", label: t("Генерация изображений") },
                  { value: "text-to-video", label: t("Генерация видео") },
                  { value: "text-to-audio", label: t("Генерация звуков") },
                  { value: "automatic-speech-recognition", label: t("Расшифровка аудио") },
                ]}
              />
            </fieldset>
          )}
          {!localOnly &&
            ["text-to-video", "automatic-speech-recognition"].includes(task) && (
              <fieldset>
                <legend>
                  {t(task === "automatic-speech-recognition" ? "Язык распознавания" : "Язык генерации")}
                </legend>
                <CatalogSelect
                  label={t(task === "automatic-speech-recognition" ? "Язык распознавания" : "Язык генерации")}
                  value={modelLanguage}
                  onChange={setModelLanguage}
                  options={[
                    { value: "", label: t("Любой язык") },
                    ...modelLanguages.map((language) => ({ value: language.code, label: t(language.label) })),
                    { value: "unknown", label: t("Не указано") },
                  ]}
                />
              </fieldset>
            )}
          <fieldset>
            <legend>{t("Цензура")}</legend>
            <CatalogSelect
              label={t("Цензура")}
              value={censorship}
              onChange={setCensorship}
              options={[
                { value: "", label: t("Любая версия") },
                { value: "censored", label: t("С цензурой") },
                { value: "uncensored", label: t("Без цензуры") },
                { value: "unknown", label: t("Не указано") },
              ]}
            />
          </fieldset>
          {!audioMode && <fieldset>
            <legend>{t("Размер модели")}</legend>
            <div className="catalog-size-value">
              {t("Параметры")}{" "}
              <strong>
                {Number.isFinite(parameterLimits[sizeIndex])
                  ? t("До") + " " + parameterLimits[sizeIndex] + "B"
                  : t("Без ограничений")}
              </strong>
            </div>
            <SnapSlider
              value={sizeIndex}
              min={0}
              max={parameterLimits.length - 1}
              marks={parameterLimits.map((_, index) => index)}
              label={t("Максимальный размер модели")}
              onChange={setSizeIndex}
            />
            <div className="catalog-slider-labels">
              <span>1B</span>
              <span>{t("Все")}</span>
            </div>
          </fieldset>}
          {task !== "text-to-image" && !audioMode && <fieldset>
            <legend>{t("Скорость генерации")}</legend>
            <div className="catalog-size-value">
              {t("Минимум")}{" "}
              <strong>
                {minSpeed > 0 ? t("От {{value}} ток/с", { value: minSpeed }) : t("Любая")}
              </strong>
            </div>
            <SnapSlider
              value={speedIndex}
              min={0}
              max={speedLimits.length - 1}
              marks={speedLimits.map((_, index) => index)}
              label={t("Минимальная скорость генерации")}
              onChange={setSpeedIndex}
            />
            <div className="catalog-slider-labels">
              <span>{t("Любая")}</span>
              <span>120+ {t("ток/с")}</span>
            </div>
          </fieldset>}
          <fieldset>
            <legend>{t("Размер на диске")}</legend>
            <CatalogSelect
              label={t("Максимальный размер на диске")}
              value={diskLimit}
              onChange={setDiskLimit}
              options={["all", "4", "8", "16", "32", "64"].map((value) => ({
                value,
                label: value === "all" ? t("Без ограничений") : t("До") + " " + value + " " + t("ГБ"),
              }))}
            />
          </fieldset>
          {(availableQuants.length > 0 || facets.loading) && (
            <fieldset>
              <legend>{t("Квантование")}</legend>
              <input
                className="catalog-facet-search"
                type="search"
                aria-label={t("Поиск квантования")}
                placeholder={t("Найти квант")}
                value={quantSearch}
                onChange={(event) => setQuantSearch(event.target.value)}
              />
              <div className="catalog-facet-scroll">
                {quantOptions.map((quant) => (
                  <label key={quant}>
                    <input
                      type="checkbox"
                      checked={quants.includes(quant)}
                      onChange={() => setQuants((current) => toggle(current, quant))}
                    />
                    <span>{t(quant)}</span>
                  </label>
                ))}
              </div>
              {facets.loading && <small className="catalog-facet-loading">{t("Уточняем варианты…")}</small>}
            </fieldset>
          )}
          <fieldset>
            <legend>{t("Семейство")}</legend>
            <input
              className="catalog-facet-search"
              type="search"
              aria-label={t("Поиск семейства")}
              placeholder={t("Найти семейство")}
              value={familySearch}
              onChange={(event) => setFamilySearch(event.target.value)}
            />
            <div className="catalog-facet-scroll">
              {familyOptions.map((family) => (
                <label key={family}>
                  <input
                    type="checkbox"
                    checked={families.includes(family)}
                    onChange={() => setFamilies((current) => toggle(current, family))}
                  />
                  <span>{t(family)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </aside>
      </div>
      {deleteTarget && (
        <DeleteConfirmation
          kind="model"
          name={deleteTarget.name}
          busy={!!setup.deleting}
          error={deleteError}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
