export type TokenUsage = {
  estimatedCostUSD?: number | null;
  confirmedCostUSD?: number | null;
  speedSaveError?: string;
  source?: "api" | "local";
  id: string;
  requestId: string;
  taskId?: string;
  model: string;
  purpose: string;
  reasoning: boolean;
  contextLimit: number;
  startedAt: number;
  status: "running" | "completed" | "incomplete";
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs?: number;
  loadMs?: number;
  prefillMs?: number;
  timeToFirstTokenMs?: number|null;
  cachedInputTokens?: number|null;
  newInputTokens?: number|null;
  draftTokens?: number|null;
  acceptedDraftTokens?: number|null;
  generationMs?: number;
  liveTokensPerSecond?: number;
  speedUpdatedAt?: number;
};
/** Weighted by actual decoding time; missing timings do not become zero speed. */
export function averageTokenSpeed(records: TokenUsage[]): number | null {
  const measured = records.filter(
    (r) =>
      r.status === "completed" &&
      r.source !== "api" && !r.model.startsWith("api:") &&
      typeof r.outputTokens === "number" &&
      Number.isFinite(r.outputTokens) &&
      r.outputTokens >= 0 &&
      typeof r.generationMs === "number" &&
      Number.isFinite(r.generationMs) &&
      r.generationMs > 0,
  );
  if (!measured.length) return null;
  return (
    (measured.reduce((sum, r) => sum + r.outputTokens!, 0) * 1000) /
    measured.reduce((sum, r) => sum + r.generationMs!, 0)
  );
}
function baseRequestId(requestId: string): string {
  const compactIndex = requestId.indexOf(":compact:");
  return compactIndex >= 0 ? requestId.slice(0, compactIndex) : requestId;
}
export function lastGenerationRecords(records: TokenUsage[], requestId?: string): TokenUsage[] {
  const latest = records.reduce<TokenUsage | undefined>(
    (last, record) => (!last || record.startedAt >= last.startedAt ? record : last),
    undefined,
  );
  const id = requestId ?? (latest?.requestId ? baseRequestId(latest.requestId) : undefined);
  return id
    ? records.filter((record) => record.requestId === id || record.requestId.startsWith(`${id}:`))
    : [];
}
export function mergeTokenUsage(records: TokenUsage[], record: TokenUsage) {
  const index = records.findIndex((item) => item.id === record.id);
  if (index < 0) return [...records, record];
  if (records[index].status !== "running" && record.status === "running") return records;
  const next = [...records];
  next[index] = { ...records[index], ...record };
  return next;
}
export function summarizeTokens(records: TokenUsage[]) {
  const valid = (v: number | null) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  return {
    inputKnown: records.filter((r) => valid(r.inputTokens)).length,
    outputKnown: records.filter((r) => valid(r.outputTokens)).length,
    input: records.reduce((sum, r) => sum + (valid(r.inputTokens) ? r.inputTokens! : 0), 0),
    output: records.reduce((sum, r) => sum + (valid(r.outputTokens) ? r.outputTokens! : 0), 0),
    calls: records.length,
    incomplete: records.filter((r) => !valid(r.inputTokens) || !valid(r.outputTokens)).length,
    maxInput: Math.max(0, ...records.map((r) => (valid(r.inputTokens) ? r.inputTokens! : 0))),
  };
}

function validCost(value: unknown): value is number {
 return typeof value==="number"&&Number.isFinite(value)&&value>=0;
}
function recordCost(record: TokenUsage): { value: number; confirmed: boolean } | null {
 if(validCost(record.confirmedCostUSD))return {value:record.confirmedCostUSD,confirmed:true};
 if(validCost(record.estimatedCostUSD))return {value:record.estimatedCostUSD,confirmed:false};
 return null;
}
/** Sum physical API calls once, preferring provider-confirmed cost over estimated rates. */
export function summarizeCost(records: TokenUsage[]) {
 const api=[...new Map(records.filter(record=>record.source==="api"||record.model.startsWith("api:")).map(record=>[record.id,record])).values()];
 const priced=api.map(recordCost).filter((item): item is { value: number; confirmed: boolean }=>item!==null);
 return {
  value:priced.length?priced.reduce((sum,item)=>sum+item.value,0):null,
  incomplete:priced.length<api.length,
  allConfirmed:priced.length>0&&priced.length===api.length&&priced.every(item=>item.confirmed),
 };
}
/** Separate provider-confirmed billing from catalog-estimated costs without double-counting any call. */
export function summarizeCostBreakdown(records: TokenUsage[]) {
 const api=[...new Map(records.filter(record=>record.source==="api"||record.model.startsWith("api:")).map(record=>[record.id,record])).values()];
 let confirmedSum=0,confirmedCalls=0,estimatedSum=0,estimatedCalls=0;
 for(const record of api){
  const item=recordCost(record);
  if(!item)continue;
  if(item.confirmed){confirmedSum+=item.value;confirmedCalls++;}
  else{estimatedSum+=item.value;estimatedCalls++;}
 }
 const pricedCalls=confirmedCalls+estimatedCalls;
 return {
  confirmed:confirmedCalls?confirmedSum:null,
  estimated:estimatedCalls?estimatedSum:null,
  confirmedCalls,
  estimatedCalls,
  total:{
   value:pricedCalls?confirmedSum+estimatedSum:null,
   incomplete:pricedCalls<api.length,
   allConfirmed:confirmedCalls>0&&confirmedCalls===api.length,
  },
 };
}
/** Sum known cost for cloud API context compaction calls only; returns null if local or unpriced. */
export function summarizeCompactionCost(records: TokenUsage[]) {
 const apiCompaction=[...new Map(
  records
   .filter(record=>record.purpose==="compaction"&&(record.source==="api"||record.model.startsWith("api:")))
   .map(record=>[record.id,record]),
 ).values()];
 const priced=apiCompaction.map(recordCost).filter((item): item is { value: number; confirmed: boolean }=>item!==null);
 if(!priced.length)return null;
 return {
  value:priced.reduce((sum,item)=>sum+item.value,0),
  incomplete:priced.length<apiCompaction.length,
  allConfirmed:priced.length===apiCompaction.length&&priced.every(item=>item.confirmed),
  calls:apiCompaction.length,
 };
}
export function formatCost(cost: { value: number | null; incomplete?: boolean; allConfirmed?: boolean }, language?:string) {
 if(cost.value===null)return "—";
 const prefix=cost.allConfirmed?"$":"≈ $";
 return prefix+cost.value.toLocaleString(language,{maximumSignificantDigits:6})+(cost.incomplete?"+":"");
}
