import { locale, t } from "../../i18n";
import type { ImageSpeedSample } from "../../lib/modelSpeed";
export function ImageSpeedValue({sample}:{sample:ImageSpeedSample|null}){
 return <span className="catalog-tag-speed" data-tooltip={sample?t("Measured image time: {{width}}×{{height}}, {{steps}} steps, {{count}} successful images on this device",{width:sample.width,height:sample.height,steps:sample.steps,count:sample.count})+(sample.mode==="resident-series"?" · "+t("Image series, reused model"):""):t("No successful image timing for this model on this device")}>
 {sample?<>{t("≈ {{seconds}} s/image",{seconds:(sample.generationMs/1000).toLocaleString(locale(),{maximumFractionDigits:1})})} · {sample.width}×{sample.height} · {t("{{steps}} steps",{steps:sample.steps})}</>:t("Image time not measured")}
 </span>;
}
