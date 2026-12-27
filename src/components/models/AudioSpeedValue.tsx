import {locale,t} from "../../i18n";
import type {AudioSpeedSample} from "../../lib/modelSpeed";
export function AudioSpeedValue({sample,count=1}:{sample:AudioSpeedSample|null;count?:number}){
 const seconds=(ms:number)=>(ms/1000).toLocaleString(locale(),{maximumFractionDigits:1});
 return <span className="catalog-tag-speed" data-tooltip={sample?t("Measured audio time from {{samples}} successful clips on this device",{samples:sample.samples}):t("No successful audio timing for these settings on this device")}>
 {sample?<>{t("≈ {{seconds}} s/audio",{seconds:seconds(sample.generationMs)})}{count>1&&<> · {t("≈ {{seconds}} s total",{seconds:seconds(sample.generationMs*count)})}</>}</>:t("Audio time not measured")}</span>;
}
