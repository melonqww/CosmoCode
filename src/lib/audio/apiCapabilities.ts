import type {ApiPresetKey} from "../../types/workspace";
export function apiAudioKind(provider:ApiPresetKey|string,id:string,baseUrl:string):"music"|"sound"|null {
 const base=baseUrl.trim().replace(/\/+$/,"");
 if(provider==="google"&&base==="https://generativelanguage.googleapis.com/v1beta/openai"&&["lyria-4","lyria-3.5","lyria-3-clip-preview"].includes(id))return "music";
 if(provider==="elevenlabs"&&base==="https://api.elevenlabs.io/v1") {if(["music_v1","music_v2","music_v2_5"].includes(id))return "music";if(["eleven_text_to_sound_v2","eleven_text_to_sound_v3"].includes(id))return "sound";}
 return null;
}
export function knownAudioModelRef(ref:string){return /^api:(google:lyria-(4|3\.5|3-clip-preview)|elevenlabs:(music_v1|music_v2|music_v2_5|eleven_text_to_sound_v[23]))$/.test(ref);}
