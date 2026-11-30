import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ApiProviderConfig } from "../../types/workspace";
import { parseApiModelRef } from "../settings/ApiProviderSettings";
import { t } from "../../i18n";
type Price = {text?:{input?:{price?:number;overrides?:unknown[]};output?:{price?:number;overrides?:unknown[]}}};
const cache = new Map<string,Promise<Record<string,Price>>>();
const invalidated = new Map<string,number>();
export function ApiModelPrice({model,config}:{model:string;config?:ApiProviderConfig}){
 const ref=parseApiModelRef(model);const preset=ref?.preset??config?.preset;
 const base=preset?config?.providers?.[preset]?.baseUrl||(preset===config?.preset?config?.baseUrl:"")||"":"";
 const [prices,setPrices]=useState<{base:string;rows:Record<string,Price>}|null>(null);
 useEffect(()=>{
  let alive=true;let stop:(()=>void)|undefined;
  const load=()=>{if(!base)return;let request=cache.get(base);if(!request){request=invoke<Record<string,Price>>("models_dev_pricing",{baseUrl:base}).catch(()=>{cache.delete(base);return {};});cache.set(base,request);}void request.then(rows=>{if(alive)setPrices({base,rows});});};
  load();void listen("cosmocode-thinking-registry-updated",()=>{const now=Date.now();if(now-(invalidated.get(base)??0)>500){invalidated.set(base,now);cache.delete(base);}load();}).then(fn=>{if(alive)stop=fn;else fn();}).catch(()=>{});
  return ()=>{alive=false;stop?.();};
 },[base]);
 const price=prices?.base===base?prices.rows[ref?.modelId??""]?.text:undefined;
 const format=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0?"$"+value.toLocaleString(undefined,{maximumSignificantDigits:6}):"—";
 return <small className="api-model-price">{t("Вход")} {format(price?.input?.price)} · {t("Выход")} {format(price?.output?.price)} / 1M</small>;
}
