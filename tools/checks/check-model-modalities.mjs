import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: [path.resolve("src/lib/modelModalities.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  external: ["react", "@tauri-apps/api/core", "@tauri-apps/api/event"],
  plugins: [
    {
      name: "stub-runtime",
      setup(b) {
        b.onResolve({ filter: /^(react|@tauri-apps\/api\/.*)$/ }, (args) => ({
          path: args.path,
          namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const useEffect=()=>{};export const useState=(x)=>[x,()=>{}];export const invoke=async()=>({});export const listen=async()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});

const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const { restrictedFormatsFor, resolveApiModelModalities, resolveLocalModelModalities } = mod;

// Verify against real bundled models_dev_snapshot.json
const snapshot = JSON.parse(fs.readFileSync(path.resolve("src-tauri/src/models_dev_snapshot.json"), "utf8"));
const mimeLabel = (cat, sub) => {
  const m = {
    "image:jpeg": "JPEG", "image:jpg": "JPEG", "image:png": "PNG", "image:webp": "WebP", "image:gif": "GIF",
    "image:heic": "HEIC", "image:heif": "HEIF", "audio:wav": "WAV", "audio:mpeg": "MP3", "audio:mp3": "MP3",
    "audio:ogg": "OGG", "audio:opus": "OPUS", "audio:flac": "FLAC", "audio:aac": "AAC", "audio:m4a": "M4A",
    "audio:mp4": "M4A", "audio:webm": "WebM", "audio:aiff": "AIFF", "audio:pcm": "PCM", "audio:l16": "PCM",
    "audio:alaw": "PCMA", "audio:mulaw": "PCMU", "video:mp4": "MP4", "video:webm": "WebM", "video:mpeg": "MPEG",
    "video:mpg": "MPEG", "video:mov": "MOV", "video:quicktime": "MOV", "video:avi": "AVI", "video:x-flv": "FLV",
    "video:wmv": "WMV", "video:3gpp": "3GP",
  };
  return m[`${cat}:${sub}`] || sub.toUpperCase();
};
function parseSnapshotModalities(item) {
  const parse = (arr = []) => {
    const cats = [], formats = {};
    for (const raw of arr) {
      const l = String(raw).toLowerCase();
      if (l === "text") { if (!cats.includes("text")) cats.push("text"); }
      else if (l === "image" || l.startsWith("image/")) {
        if (!cats.includes("image")) cats.push("image");
        if (l.startsWith("image/")) {
          formats.image ??= [];
          const f = mimeLabel("image", l.slice(6));
          if (!formats.image.includes(f)) formats.image.push(f);
        }
      } else if (l === "audio" || l.startsWith("audio/")) {
        if (!cats.includes("audio")) cats.push("audio");
        if (l.startsWith("audio/")) {
          formats.audio ??= [];
          const f = mimeLabel("audio", l.slice(6));
          if (!formats.audio.includes(f)) formats.audio.push(f);
        }
      } else if (l === "video" || l.startsWith("video/")) {
        if (!cats.includes("video")) cats.push("video");
        if (l.startsWith("video/")) {
          formats.video ??= [];
          const f = mimeLabel("video", l.slice(6));
          if (!formats.video.includes(f)) formats.video.push(f);
        }
      }
    }
    return { cats, formats };
  };
  const i = parse(item.modalities?.input);
  const o = parse(item.modalities?.output);
  return { input: i.cats, output: o.cats, inputFormats: i.formats, outputFormats: o.formats };
}

// 1. Google gemini-4-neon: full text + image + video + audio, all standard (no format restriction)
const neonReg = { "gemini-4-neon": parseSnapshotModalities(snapshot.google.models["gemini-4-neon"]) };
const neon = resolveApiModelModalities("google", "gemini-4-neon", undefined, neonReg);
assert.deepEqual(neon.input, ["text", "image", "video", "audio"]);
assert.deepEqual(neon.output, ["text"]);
assert.equal(restrictedFormatsFor("image", neon.inputFormats), null);
assert.equal(restrictedFormatsFor("video", neon.inputFormats), null);
assert.equal(restrictedFormatsFor("audio", neon.inputFormats), null);

// 2. OpenAI gpt-6.3-astra: text + image + audio, all standard
const astraReg = { "gpt-6.3-astra": parseSnapshotModalities(snapshot.openai.models["gpt-6.3-astra"]) };
const astra = resolveApiModelModalities("openai", "gpt-6.3-astra", undefined, astraReg);
assert.deepEqual(astra.input, ["text", "image", "audio"]);
assert.deepEqual(astra.output, ["text"]);
assert.equal(restrictedFormatsFor("image", astra.inputFormats), null);
assert.equal(restrictedFormatsFor("audio", astra.inputFormats), null);

// 3. OpenAI gpt-audio-1.5: audio input restricted to WAV, MP3 only; audio output is standard (6 formats)
const audioReg = { "gpt-audio-1.5": parseSnapshotModalities(snapshot.openai.models["gpt-audio-1.5"]) };
const audioModel = resolveApiModelModalities("openai", "gpt-audio-1.5", undefined, audioReg);
assert.deepEqual(restrictedFormatsFor("audio", audioModel.inputFormats), ["WAV", "MP3"]);
assert.equal(restrictedFormatsFor("audio", audioModel.outputFormats), null);

// 4. x-ai/grok-imagine-video: video input & output restricted to MP4 only
const grokReg = { "x-ai/grok-imagine-video": parseSnapshotModalities(snapshot.openrouter.models["x-ai/grok-imagine-video"]) };
const grokVid = resolveApiModelModalities("openrouter", "x-ai/grok-imagine-video", undefined, grokReg);
assert.deepEqual(restrictedFormatsFor("video", grokVid.inputFormats), ["MP4"]);
assert.deepEqual(restrictedFormatsFor("video", grokVid.outputFormats), ["MP4"]);
assert.equal(restrictedFormatsFor("image", grokVid.inputFormats), null);

// 5. PNG-only image model shows restriction; PNG+JPEG shows standard
assert.deepEqual(restrictedFormatsFor("image", { image: ["PNG"] }), ["PNG"]);
assert.deepEqual(restrictedFormatsFor("image", { image: ["JPEG"] }), ["JPEG"]);
assert.equal(restrictedFormatsFor("image", { image: ["PNG", "JPEG"] }), null);

// 6. Local GGUF without mmproj flags missingMmproj cleanly
const localMissing = resolveLocalModelModalities({
  name: "qwen3.5:4b",
  inputModalities: ["text"],
  outputModalities: ["text"],
  readiness: "text_only_missing_mmproj",
});
assert.equal(localMissing.missingMmproj, true);
assert.deepEqual(localMissing.input, ["text"]);

console.log("PASS real models.dev modalities, MIME format restrictions, and local GGUF readiness verified");
