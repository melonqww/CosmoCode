export type ThinkingInfo = {mode:string;values:(string|boolean)[];default?:string|boolean};
export type ThinkingPreference = {enabled:boolean;level?:string};
export function thinkingBadge(support:ThinkingInfo|null, pref?:ThinkingPreference):string|null {
 if(!support||support.mode==='none'||support.mode==='unknown')return null;
 if(support.mode==='toggle'&&!pref&&support.default==null)return 'Автоматически';
 const levels=support.values.filter((value):value is string=>typeof value==='string');
 if(support.mode!=='always'&&support.mode!=='levels'&&!(pref?.enabled??support.default!==false))return 'Размышления выключены';
 const level=levels.includes(pref?.level??'')&&pref?.enabled?pref.level:typeof support.default==='string'&&levels.includes(support.default)?support.default:support.mode==='levels'?'auto':levels[0];
 if(level){const labels:Record<string,string>={auto:'Автоматически',none:'Выключено',minimal:'Минимальное',low:'Низкое',medium:'Среднее',high:'Высокое',xhigh:'Очень высокое',max:'Максимальное'};return labels[level]??level;}
 return 'Размышления включены';
}
