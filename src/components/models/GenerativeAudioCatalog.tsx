import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../../i18n";
import { readableAudioError } from "../../lib/audio/errors";
import {
  AUDIO_LARGE_DOWNLOAD_BYTES, audioGroupName, audioRequiresLicenseAcceptance, audioSize, audioQuant,
  notifyAudioModelsChanged, runAudioDownload, cancelAudioDownload, useAudioDownloads,
  type AudioPackage, type AudioPreview, type InstalledAudio,
} from "../../lib/generativeAudioCatalog";
import { CatalogCardHeader, CatalogCardQuantization, CatalogCardFooter, catalogModelSize } from "./CatalogCardLayout";
import { CatalogModelDialog } from "./CatalogModelDialog";
import "./GenerativeAudioCatalog.css";

export function AudioCatalogCard({ packages, installedModels, runtimeReady, onChanged, onPreview }: {
  packages: AudioPackage[];
  installedModels: InstalledAudio[];
  runtimeReady?: boolean;
  onChanged: () => Promise<void>;
  onPreview: (id: string, force?: boolean) => Promise<AudioPreview>;
}) {
  const downloads = useAudioDownloads();
  const [choice, setChoice] = useState(""), [previews, setPreviews] = useState<Record<string, AudioPreview>>({});
  const [details, setDetails] = useState(false), [pending, setPending] = useState<{local:boolean;preview:AudioPreview;pkg:AudioPackage}|null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [previewErrors,setPreviewErrors]=useState<Record<string,string>>({});
  const pkg = packages.find(p => p.id === choice)
    ?? packages.find(p => downloads[p.id]?.state === "running")
    ?? packages.find(p => installedModels.some(m => m.displayName === p.displayName)) ?? packages[0];
  const installed = installedModels.find(m => m.displayName === pkg.displayName);
  const download = downloads[pkg.id], job = download?.state === "running" ? download.requestId : "";
  const progress = download?.progress, preview = previews[pkg.id];
  const bytes = installed?.size ?? preview?.bytes;
  const ids = packages.map(p=>p.id).join(",");
  useEffect(() => {
    let alive = true;
    const fetchAll = async () => {
      for (const id of ids.split(",").filter(Boolean)) {
        if(!alive)break;
        try {
          const value = await onPreview(id);
          if (alive) {setPreviews(current => ({...current,[id]:value}));setPreviewErrors(current=>({...current,[id]:""}));}
        } catch (reason) {
          if (alive) setPreviewErrors(current=>({...current,[id]:readableAudioError(reason).message}));
        }
      }
    };
    void fetchAll();
    return () => {alive = false;};
  }, [ids, onPreview]);

  const retry = () => {
    setError("");
    void onPreview(pkg.id, true).then(value => {setPreviews(current=>({...current,[pkg.id]:value}));setPreviewErrors(current=>({...current,[pkg.id]:""}));})
      .catch(reason=>setPreviewErrors(current=>({...current,[pkg.id]:readableAudioError(reason).message})));
  };
  const action = async (task: () => Promise<void>) => {
    if (busy || job) return;
    setBusy(true); setError("");
    try { await task(); await onChanged(); notifyAudioModelsChanged(); }
    catch (reason) { setError(readableAudioError(reason).message); }
    finally { setBusy(false); }
  };
  const performInstall = (request:{local:boolean;preview:AudioPreview;pkg:AudioPackage}, licenseAccepted:boolean, largeDownloadApproved:boolean) => {
    if (busy || job) return;
    const {local,preview,pkg}=request;
    void action(async () => {
      let localPath: string | null = null;
      if (local) {
        const file = await open({multiple:false,filters:[{name:"GGUF",extensions:["gguf"]}]});
        if (typeof file !== "string") return;
        localPath = file;
      }
      await runAudioDownload(pkg.id, "install_generative_audio_model", {packageId:pkg.id,
        revision:preview.revision, licenseAccepted, largeDownloadApproved,
        approvedBytes:preview.bytes, localPath});
    });
  };
  const requestInstall = (local:boolean) => {
    if (!preview || busy || job || (!local&&!preview.canDownload)) return;
    const request={local,preview,pkg};
    setDetails(false);
    if (audioRequiresLicenseAcceptance(pkg) || (!local&&preview.bytes>AUDIO_LARGE_DOWNLOAD_BYTES)) setPending(request);
    else performInstall(request,false,false);
  };
  const remove = () => {
    if (!installed || !window.confirm(t("Remove audio model {{model}}?",{model:pkg.displayName}))) return;
    void action(()=>invoke("delete_audio_model",{id:installed.name}));
  };
  return <article className="catalog-model-card audio-catalog-card" data-audio-package={pkg.id}>
    <CatalogCardHeader mark={pkg.displayName[0]} title={<button className="catalog-model-title-action" type="button"
      data-tooltip={t("Model details")} aria-haspopup="dialog" onClick={()=>setDetails(true)}>{audioGroupName(pkg)}</button>}
      provider={pkg.repo.split("/")[0]}/>
    <div className="catalog-model-tags">
      <span>{t(pkg.kind==="music"?"Музыка":"Звуковые эффекты")}</span>
      <span>GGUF</span><span>audio.cpp · CPU</span>
      {pkg.experimental&&<span>{t("Экспериментальная поддержка")}</span>}
      {installed?.readiness==="missing-audio-model"&&<span className="catalog-tag-incompatible">{t("Audio model files missing")}</span>}
      {installed?.readiness==="missing-audio-runtime"&&runtimeReady===false&&<span className="catalog-tag-incompatible">{t("Audio runtime required")}</span>}
    </div>
    <CatalogCardQuantization name={audioGroupName(pkg)} value={pkg.id} onChange={id=>{setChoice(id);setError("");}}
      options={packages.map(p=>({value:p.id,label:audioQuant(p)+(installedModels.some(m=>m.displayName===p.displayName)?" · "+t("Установлено"):"")}))}/>
    {packages.filter(p=>downloads[p.id]?.state==="running").map(p=>{const active=downloads[p.id];const pr=active.progress??(p.id===pkg.id?progress:undefined);return <div key={p.id} className="catalog-download" role="status">
      <div><span>{audioQuant(p)} · {pr?audioSize(pr.received)+" / "+audioSize(pr.total):t("Подготовка аудио…")}</span></div>
      <progress max={pr?.total??1} value={pr?.received??0}/>{p.id!==pkg.id&&<button type="button" className="catalog-inline-action" onClick={()=>void cancelAudioDownload(active.requestId)}>{t("Отменить загрузку")}</button>}</div>;})}
    <CatalogCardFooter size={bytes?catalogModelSize(bytes):t("Уточняем размер…")} description={t(installed?"На диске":"Размер файлов GGUF")}>
      {installed&&<><button className="catalog-remove" aria-label={t("Remove model")} data-tooltip={t("Remove model")} type="button" disabled={busy||!!job} onClick={remove}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg></button><span className="catalog-installed">{t("Установлено")}</span></>}
      {job?<button className="catalog-secondary" type="button" disabled={download?.cancelling} onClick={()=>void cancelAudioDownload(job)}>{t("Отменить загрузку")}</button>
        :!installed&&<button className="catalog-primary" type="button" disabled={busy||!preview||!preview.canDownload} onClick={()=>requestInstall(false)}>{t("Скачать модель")}</button>}
    </CatalogCardFooter>
    {details&&<CatalogModelDialog title={audioGroupName(pkg)} onClose={()=>setDetails(false)} actions={<>
      <button className="cancel-button" type="button" onClick={()=>setDetails(false)}>{t("Закрыть")}</button>
      <button className="create-button" type="button" disabled={busy||!!job||!preview} onClick={()=>requestInstall(true)}>{t("Добавить из файла")}</button>
    </>}>{preview?<><p>{preview.file.split("/").pop()} · {catalogModelSize(preview.bytes)}</p>
      <small>{t("Ревизия")}: {preview.revision.slice(0,12)} · SHA-256: {preview.sha256}</small>
      <p>{pkg.attribution} · {pkg.license}</p>
      <div className="catalog-dialog-links"><button type="button" className="catalog-inline-action" onClick={()=>void openUrl(preview.licenseUrl)}>{t("Лицензия модели")}</button>
      <button type="button" className="catalog-inline-action" onClick={()=>void openUrl(preview.sourceUrl)}>{t("Карточка модели")}</button></div>
      {installed?.readiness==="missing-audio-model"&&<p>{t("Remove incomplete audio model and download again?")}</p>}</>:<button type="button" className="catalog-inline-action" onClick={retry}>{t("Повторить")}</button>}</CatalogModelDialog>}
    {pending&&<CatalogModelDialog title={pending.local?t("Добавить из файла"):t("Скачать модель")} onClose={()=>setPending(null)} actions={<>
      <button className="cancel-button" type="button" onClick={()=>setPending(null)}>{t("Отмена")}</button>
      <button className="create-button" type="button" onClick={()=>{
        const request=pending;setPending(null);
        performInstall(request,audioRequiresLicenseAcceptance(request.pkg),!request.local&&request.preview.bytes>AUDIO_LARGE_DOWNLOAD_BYTES);
      }}>{audioRequiresLicenseAcceptance(pending.pkg)?t(pending.local?"Accept license and import":"Accept license and download"):t("Скачать модель")}</button>
    </>}><p>{pending.pkg.displayName} · {catalogModelSize(pending.preview.bytes)}</p>
      {audioRequiresLicenseAcceptance(pending.pkg)?<p>{t("This publisher requires you to accept the license before using this model.")}</p>:<p>{t("Confirm the large model download.")}</p>}
      <button type="button" className="catalog-inline-action" onClick={()=>void openUrl(pending.preview.licenseUrl)}>{t("Лицензия модели")}: {pending.pkg.license}</button>
    </CatalogModelDialog>}
    {(error||previewErrors[pkg.id]||download?.error)&&<p className="catalog-error" role="alert">{error||previewErrors[pkg.id]||readableAudioError(download!.error).message}
      <button type="button" className="catalog-inline-action" disabled={busy||!!job} onClick={retry}>{t("Повторить")}</button></p>}
  </article>;
}
