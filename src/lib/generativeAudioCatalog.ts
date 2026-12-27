import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { HfModel } from "./huggingFace";
export type AudioPackage = {
    id: string;
    displayName: string;
    kind: "music" | "sound";
    files: string[];
    family: string;
    repo: string;
    experimental: boolean;
    license: string;
    attribution: string;
};
export type AudioPreview = {
    package: AudioPackage;
    revision: string;
    file: string;
    bytes: number;
    sha256: string;
    licenseUrl: string;
    sourceUrl: string;
    canDownload: boolean;
};
export type AudioCatalog = {
    packages: AudioPackage[];
    runtimeReady: boolean;
    runtimeBytes: number;
    runtimeVersion: string;
    exportFormats: string[];
};
export type InstalledAudio = {
    name: string;
    displayName: string;
    readiness: string;
    size: number;
};
const previews = new Map<string, Promise<AudioPreview>>();
export function previewAudioPackage(id: string, force = false) {
    if (force) previews.delete(id); let pending = previews.get(id); if (!pending) {
    pending = invoke<AudioPreview>("preview_generative_audio_model", { packageId: id }).catch(error => { previews.delete(id); throw error; });
    previews.set(id, pending);
} return pending; }
export const audioSize = (bytes: number) => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + " GB" : (bytes / 1e6).toFixed(1) + " MB";
export function audioQuant(p: AudioPackage) { return p.id.endsWith("_q8dit") ? "Q8_0 DiT / BF16" : p.id.match(/(q8_0|bf16|f16)$/)?.[0].toUpperCase() ?? "GGUF"; }
export const AUDIO_LARGE_DOWNLOAD_BYTES = 500_000_000;
export function audioRequiresLicenseAcceptance(p: AudioPackage) { return p.family === "stable_audio"; }
export function audioGroupId(p: AudioPackage) { return [p.family,p.kind,p.repo,p.id.replace(/_(q8_0|q8dit|bf16|f16)$/i, "")].join("|"); }
export function audioGroupName(p: AudioPackage) { return p.displayName.replace(/\s+(?:Q8_0 DiT GGUF \(BF16 planner\)|Q8_0(?: GGUF)?|BF16(?: GGUF)?|F16(?: GGUF)?)$/i, ""); }
export function audioPackageFits(p: AudioPackage, installed: InstalledAudio[], metadata: Record<string, AudioPreview>, quants: string[], diskLimit: string) {
    const bytes = installed.find(m => m.displayName === p.displayName)?.size ?? metadata[p.id]?.bytes ?? null;
    return (!quants.length || quants.includes(audioQuant(p))) && (diskLimit === "all" || (bytes !== null && bytes <= Number(diskLimit) * 1024 ** 3));
}
export function audioCatalogRows(packages: AudioPackage[], installed: InstalledAudio[], metadata: Record<string, AudioPreview>): HfModel[] {
    const groups = new Map<string, AudioPackage[]>();
    for (const pkg of packages) {
      const key = audioGroupId(pkg);
      const group = groups.get(key);
      if (group && group[0].family === pkg.family && group[0].repo === pkg.repo && group[0].kind === pkg.kind) group.push(pkg);
      else if (group) groups.set(pkg.id, [pkg]);
      else groups.set(key, [pkg]);
    }
    return [...groups.entries()].map(([key, choices]) => {
      const local = choices.map(p => installed.find(m => m.displayName === p.displayName)).find(Boolean);
      return {id:"audio-package:"+key, name:audioGroupName(choices[0]), family:choices[0].family, billions:0,
        variants:choices.map(p=>({quant:audioQuant(p),files:p.files,bytes:installed.find(m=>m.displayName===p.displayName)?.size??metadata[p.id]?.bytes??null,complete:true})),
        task:"text-to-audio",downloads:0,gated:false,format:"GGUF",localTag:local?.name};
    });
}
export function isNamedAudioSearch(query: string, packages: AudioPackage[]) { const text = query.trim().toLowerCase().replace(/[_-]/g, " "); if (text.length < 3)
    return false; return packages.some(p => [p.displayName, p.family.replace(/_/g, " "), p.id.replace(/_/g, " ")].some(value => value.toLowerCase().includes(text))) && /audio|stable|music|sound|sfx|magenta|heart|ace.?step|moss|музык|звук/i.test(text); }
export function useGenerativeAudioCatalog() {
    const [catalog, setCatalog] = useState<AudioCatalog | null>(null), [installed, setInstalled] = useState<InstalledAudio[]>([]), [metadata, setMetadata] = useState<Record<string, AudioPreview>>({}), [error, setError] = useState("");
    const request = useRef(0), lastStarted=useRef(0);
    const refresh = useCallback(async () => {
      const seq=++request.current; lastStarted.current=Date.now();
      try {
        const [info,models]=await Promise.all([invoke<AudioCatalog>("generative_audio_catalog"),invoke<InstalledAudio[]>("local_audio_models")]);
        if(seq===request.current){setCatalog(info);setInstalled(models);setError("");}
      } catch(reason){if(seq===request.current)setError(String(reason));}
    },[]);
    useEffect(()=>{
      void refresh();
      const update=()=>void refresh();
      const focus=()=>{if(Date.now()-lastStarted.current>30_000)void refresh();};
      const visible=()=>{if(!document.hidden)focus();};
      window.addEventListener("cosmocode-audio-models-changed",update);
      window.addEventListener("focus",focus);
      document.addEventListener("visibilitychange",visible);
      return ()=>{request.current++;window.removeEventListener("cosmocode-audio-models-changed",update);window.removeEventListener("focus",focus);document.removeEventListener("visibilitychange",visible);};
    },[refresh]);
    const inspect = useCallback(async (id: string, force = false) => { const preview = await previewAudioPackage(id, force); setMetadata(current => ({ ...current, [id]: preview })); return preview; }, []);
    return { catalog, installed, metadata, error, refresh, inspect };
}
export function notifyAudioModelsChanged() { window.dispatchEvent(new Event("cosmocode-audio-models-changed")); window.dispatchEvent(new Event("cosmocode-library-changed")); }
export type AudioDownload = {
    requestId: string;
    state: "running" | "stopped";
    progress?: {
        received: number;
        total: number;
    };
    error?: string;
    cancelling?: boolean;
};
const downloads: Record<string, AudioDownload> = {};
const publishDownloads = () => window.dispatchEvent(new Event("cosmocode-audio-downloads-changed"));
export function useAudioDownloads() { const [revision, setRevision] = useState(0); useEffect(() => { const update = () => setRevision(v => v + 1); window.addEventListener("cosmocode-audio-downloads-changed", update); return () => window.removeEventListener("cosmocode-audio-downloads-changed", update); }, []); void revision; return { ...downloads }; }
export async function cancelAudioDownload(requestId:string){const job=Object.values(downloads).find(d=>d.requestId===requestId&&d.state==="running");if(!job||job.cancelling)return;job.cancelling=true;publishDownloads();await invoke("stop_audio_generation",{requestId}).catch(()=>{});}
export async function runAudioDownload(key: string, command: string, args: Record<string, unknown> = {}) { if (downloads[key]?.state === "running")
    throw Error("audio_busy"); const requestId = crypto.randomUUID(); downloads[key] = { requestId, state: "running" }; publishDownloads(); const off = await listen<{
    requestId: string;
    received: number;
    total: number;
}>("audio-download-progress", event => { if (event.payload.requestId === requestId) {
    downloads[key] = { ...downloads[key], progress: event.payload };
    publishDownloads();
} }).catch(() => undefined); try {
    if(downloads[key]?.cancelling)throw Error("audio_cancelled");
    await invoke(command, { ...args, requestId });
    delete downloads[key];
    notifyAudioModelsChanged();
}
catch (reason) {
    downloads[key] = { ...downloads[key], state: "stopped", error: String(reason) };
    throw reason;
}
finally {
    off?.();
    publishDownloads();
} }
