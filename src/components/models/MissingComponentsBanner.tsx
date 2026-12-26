import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../../i18n";
import type { MissingModelComponent } from "../../lib/inference/types";
import { modelDisplayName } from "../../lib/modelCatalog";
import { formatBytesShort, useModelComponentInstaller } from "../../lib/sdEngine";
import "./MissingComponentsBanner.css";

/**
 * Non-dismissible warning shown for a specific local model that is missing required companion files.
 * Cannot be closed because the model cannot run until all missing files are installed.
 */
export function MissingComponentsBanner({
  model,
  components,
  onInstalled,
}: {
  model: string;
  components: MissingModelComponent[];
  onInstalled: () => void | Promise<void>;
}) {
  const installer = useModelComponentInstaller(() => {
    void onInstalled();
  });

  const [localBusy,setLocalBusy]=useState(false),[localError,setLocalError]=useState("");
  async function selectLocal(role:string,found:boolean){setLocalError("");setLocalBusy(true);try{const path=found?null:await open({multiple:false,directory:false,filters:[{name:"Model weights",extensions:["gguf","safetensors"]}]});if(!found&&typeof path!=="string")return;await invoke("select_local_model_component",{model,role,path});await onInstalled()}catch(e){setLocalError(t("Could not verify the selected local component."))}finally{setLocalBusy(false)}}
  if (!components || components.length === 0) return null;

  const visionOnly = components.every(comp=>comp.role === "vision_projector");
  const downloadable = components.filter(c=>!!c.repo && c.sizeBytes>0);
  const unresolved = components.length-downloadable.length;
  const totalBytes = components.reduce((sum, c) => sum + (c.sizeBytes || 0), 0);
  const isInstallingThis = installer.installingModel === model && !installer.componentRole;

  return (
    <section
      className="missing-components-banner"
      role="alert"
      aria-label={visionOnly ? t("Vision projector is missing") : t("Не хватает файлов для запуска модели")}
    >
      <div className="missing-components-header">
        <div>
          <h3>
            {visionOnly && !downloadable.length ? t("Vision projector is missing") : visionOnly ? t("Install the vision projector for {{model}} ({{size}})",{model:modelDisplayName(model),size:formatBytesShort(totalBytes)}) : t("Для запуска «{{model}}» не хватает файлов ({{count}} · {{size}})", {
              model: modelDisplayName(model),
              count: components.length,
              size: formatBytesShort(totalBytes),
            })}
          </h3>
          <p>
            {visionOnly ? t("Text chat remains available. Download this model-specific file only if you need image input.") : t(
              "Модель нельзя выбрать в чате, пока не будут установлены обязательные дополнительные файлы.",
            )}
          </p>
        </div>
        <div className="missing-components-actions">
          {isInstallingThis ? (
            <span className="missing-components-downloading" role="status">
              {installer.percent !== null
                ? t("Скачивание… {{percent}}%", { percent: installer.percent })
                : t("Скачивание…")}
            </span>
          ) : downloadable.length ? (
            <button
              type="button"
              className="primary"
              disabled={Boolean(installer.installingModel)}
              onClick={() => {
                const files=downloadable.map(c=>c.repo+"/"+c.repoPath).join("\n");
                if(window.confirm(t("Скачать дополнительные файлы ({{size}} байт)? Проверьте условия лицензии у издателей.",{size:downloadable.reduce((sum,c)=>sum+c.sizeBytes,0).toLocaleString()})+"\n"+files))void installer.install(model);
              }}
            >
              {t("Установить")}
            </button>
          ) : <button type="button" onClick={()=>void invoke("retry_model_companion_sources",{model}).then(()=>onInstalled()).catch(()=>setLocalError(t("Could not verify the selected local component.")))}>{t("Check companion sources again")}</button>}
        </div>
      </div>

      {unresolved>0 && <p className="missing-components-error">{t("Some required files do not have a verified source. CosmoCode will check the publisher metadata; incompatible or ambiguous files are not downloaded or used automatically.")}</p>}
      <ul className="missing-components-list">
        {components.map((comp) => (
          <li key={comp.filename}>
            <strong>{comp.label}</strong>
            <span>{comp.sizeBytes>0 ? formatBytesShort(comp.sizeBytes) : t("Not verified")}</span>
            <div className="missing-components-actions">{comp.localCandidate && <button type="button" disabled={localBusy||Boolean(installer.installingModel)} title={t("Only choose a file known to match this model.")} onClick={()=>void selectLocal(comp.role,true)}>{t("Use found file: {{file}}",{file:comp.localCandidate})}</button>}<button type="button" disabled={localBusy||Boolean(installer.installingModel)} title={t("Only choose a file known to match this model.")} onClick={()=>void selectLocal(comp.role,false)}>{t("Select local file")}</button></div>
          </li>
        ))}
      </ul>

      {localError && <p className="missing-components-error" role="alert">{localError}</p>}
      {installer.error && installer.errorModel === model && !installer.componentRole && (
        <p className="missing-components-error" role="alert">
          {installer.error}
        </p>
      )}
    </section>
  );
}
