import { t } from "../../i18n";
import type { LocalModel } from "../../lib/inference/types";
import { formatBytesShort, useModelComponentInstaller } from "../../lib/sdEngine";
import "./MissingComponentsBanner.css";

/** Optional acceleration is never a model readiness dependency. */
export function OptionalMtpBanner({model, runtimeReady, onInstalled}: {
  model: LocalModel; runtimeReady: boolean; onInstalled: () => void | Promise<void>;
}) {
  const installer = useModelComponentInstaller(() => { void onInstalled(); });
  if (!model.mtpStatus) return null;
  if (model.mtpStatus === "potential") return <section className="missing-components-banner optional-mtp-banner" aria-label={t("Potential MTP companion")}><div className="missing-components-header"><div><h3>{t("Potential MTP companion")}</h3><p>{t("MTP metadata or an adjacent file was found, but the exact model pairing is not verified. Normal generation remains available; the unverified head will not be used.")}</p></div></div></section>;
  const component = model.optionalMtpComponent;
  const optional = model.mtpStatus === "available" && component?.role === "mtp_head";
  const busy = installer.installingModel === model.name && installer.componentRole === "mtp_head";
  const title = model.mtpStatus === "embedded" ? t("MTP is embedded in this model") : model.mtpStatus === "installed" ? t("MTP accelerator installed") : t("Optional MTP acceleration");
  return <section className="missing-components-banner optional-mtp-banner" aria-label={title}>
    <div className="missing-components-header">
      <div><h3>{title}</h3><p>{t("MTP may accelerate token generation on compatible models and hardware. Speed and memory use depend on the profile; ordinary chat remains available without it.")}</p>
      {model.mtpStatus !== "embedded" && !runtimeReady && <p>{t("A compatible llama.cpp runtime is required for this MTP companion.")}</p>}
      {model.mtpStatus !== "embedded" && <p>{t("External MTP starts with text-only, automatic GPU placement, F16 cache and context up to 32K. Other profiles keep normal generation.")}</p>}
      {model.mtpStatus === "installed" && runtimeReady && <p>{t("Enable MTP in model settings to try acceleration. Safety and memory checks still apply.")}</p>}</div>
      {optional && runtimeReady && <div className="missing-components-actions">
        {busy ? <><span role="status" className="missing-components-downloading">{installer.percent === null ? t("Downloading MTP") : t("Downloading MTP: {{percent}}%", {percent: installer.percent})}</span><button type="button" onClick={()=>void installer.cancel()}>{t("Cancel MTP download")}</button></> : <button type="button" className="primary" disabled={Boolean(installer.installingModel)} onClick={()=>{if(component&&window.confirm(t("Скачать дополнительные файлы ({{size}} байт)? Проверьте условия лицензии у издателей.",{size:component.sizeBytes.toLocaleString()})+"\n"+component.repo+"/"+component.repoPath))void installer.install(model.name,"mtp_head");}}>{t("Download MTP")}</button>}
      </div>}
    </div>
    {optional && component && <ul className="missing-components-list"><li><strong>{component.filename}</strong><span>{formatBytesShort(component.sizeBytes)}</span></li></ul>}
    {!!installer.error && installer.errorModel===model.name && installer.componentRole==="mtp_head" && <p className="missing-components-error" role="alert">{installer.error}</p>}
  </section>;
}
