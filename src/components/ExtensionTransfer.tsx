import {useState} from "react";
import {useTransferActivity,type TransferRecord} from "../lib/transferActivity";
import {pauseExtension,resumeExtension,cancelExtension} from "../lib/extensionTransfers";
import {useTransferRates} from "../lib/useTransferRates";
import {t,locale} from "../i18n";
import "./ExtensionTransfer.css";

export function ExtensionTransfer({kind,id,record:provided}:{kind?:"mcp"|"skill";id?:string;record?:TransferRecord}) {
  const records=useTransferActivity();
  const record=provided??records.find(item=>item.kind===kind&&item.resourceId===id&&["running","paused"].includes(item.status));
  const rates=useTransferRates(record?.status==="running"?[record]:[]);
  const [error,setError]=useState("");const [busy,setBusy]=useState(false);
  if(!record)return null;
  const run=(action:()=>Promise<unknown>)=>{setBusy(true);setError("");void action().catch(reason=>setError(String(reason))).finally(()=>setBusy(false));};
  const rate=rates[record.id],remaining=rate?.secondsRemaining;
  const mb=(value:number)=>(value/1048576).toLocaleString(locale(),{maximumFractionDigits:1});
  const percent=record.totalBytes>0?Math.min(100,record.downloadedBytes/record.totalBytes*100):undefined;
  const paused=record.status==="paused";
  const finishing=["installing","verifying","done"].includes(record.phase??"");
  return <div className="extension-transfer" role="group" aria-label={t("Загрузка {{name}}",{name:record.name})}>
    <div className="extension-transfer-meta"><span>{t(paused?"На паузе":finishing?"Устанавливаем…":"Скачиваем…")}</span><span>{percent!==undefined?Math.round(percent)+"%":""}</span></div>
    <progress max={100} value={percent}/>
    <div className="extension-transfer-meta"><span>{record.totalBytes>0?`${mb(record.downloadedBytes)} / ${mb(record.totalBytes)} ${t("МБ")}`:t("Подготовка…")}</span>
      {!paused && rate && <span>{mb(rate.bytesPerSecond)} {t("МБ/с")}{remaining!=null?" · "+t("≈ {{count}} с",{count:Math.max(1,Math.ceil(remaining))}):""}</span>}
    </div>
    <div className="extension-transfer-actions"><button type="button" disabled={busy||(!paused&&finishing)} data-tooltip={t(paused?"Продолжить установку":"Пауза сохраняет проверенные файлы. Незавершённый файл может скачаться заново.")} onClick={()=>run(()=>paused?resumeExtension(record):pauseExtension(record))}>{t(paused?"Продолжить":"Пауза")}</button><button type="button" disabled={busy} onClick={()=>run(()=>cancelExtension(record))}>{t("Отменить")}</button></div>
    {error&&<small role="alert">{error}</small>}
  </div>;
}
