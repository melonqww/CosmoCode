import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

// 1. Bundle pure image-generation contract, subagent tools/models, and React gallery/controls
const outDir = path.resolve("tests/.image-gen-check");
fs.mkdirSync(outDir, { recursive: true });

await build({
  stdin: {
    contents: `
      export * from './src/lib/imageGeneration/types';
      export { spawnSubagentTool } from './src/lib/subagents/tools';
      export { listSubagentModels } from './src/lib/subagents/models';
      export { buildSubagentCoordinatorInstruction } from './src/lib/subagents/instructions';
      export { resolveLocalModelModalities } from './src/lib/modelModalities';
      export { modelDisplayName } from './src/lib/modelCatalog';
      export { GeneratedImageGallery } from './src/components/chat/GeneratedImageGallery';
      export { ImageGenerationControls } from './src/components/models/ImageGenerationControls';
      export { LocalModelsFolderCard } from './src/components/models/LocalModelsFolderCard';
      export { MissingComponentsBanner } from './src/components/models/MissingComponentsBanner';
      export { DiffusionEngineModal } from './src/components/models/DiffusionEngineModal';
    `,
    resolveDir: process.cwd(),
  },
  outfile: path.join(outDir, "bundle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
  plugins: [
    {
      name: "stub-css-and-tauri",
      setup(b) {
        b.onResolve({ filter: /\.css$/ }, () => ({ path: "css", namespace: "stub" }));
        b.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, (args) => ({
          path: args.path,
          namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
          if (args.path === "css") return { contents: "", loader: "js" };
          if (args.path === "@tauri-apps/api/core") {
            return {
              contents: `
                export class Channel { onmessage = () => {}; }
                export async function invoke(cmd, payload) {
                  globalThis.viewerCalls?.push({cmd,payload});
                  if (cmd === "read_generated_image") return "data:image/png;base64,iVBORw0KGgo=";
                  if (cmd === "models_folder_path") return "C:\\\\Users\\\\Test\\\\AppData\\\\Local\\\\CosmoCode\\\\UserData\\\\models";
                  if (cmd === "workspace_bootstrap") return {};
                  if (cmd === "workspace_save") return;
                  return {};
                }
              `,
              loader: "js",
            };
          }
          return {
            contents: `export async function listen() { return () => {}; }`,
            loader: "js",
          };
        });
      },
    },
  ],
});

const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Node: dom.window.Node,
  localStorage: { getItem: () => null, setItem: () => {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});

const api = await import(pathToFileURL(path.join(outDir, "bundle.mjs")).href);

// 2. Aspect geometry & orientation
assert.deepEqual(api.parseAspectGeometry("16:9"), { ratio: 16 / 9, cssRatio: "16 / 9", orientation: "landscape" });
assert.deepEqual(api.parseAspectGeometry("9:16"), { ratio: 9 / 16, cssRatio: "9 / 16", orientation: "portrait" });
assert.deepEqual(api.parseAspectGeometry("1:1"), { ratio: 1, cssRatio: "1 / 1", orientation: "square" });
assert.equal(api.parseAspectGeometry(undefined, "1536x1024").orientation, "landscape");
assert.equal(api.parseAspectGeometry(undefined, "1024x1536").orientation, "portrait");
console.log("PASS aspect geometry accurately maps ratios and sizes to landscape/portrait/square");

// 3. Zero-hardcoding parameter validation
const strictCaps = {
  isImageGenerator: true,
  isPureImageModel: true,
  supportsContext: false,
  supportsReasoning: false,
  supportsImageInput: true,
  apiProtocol: "images",
  aspectRatios: ["1:1", "16:9"],
  resolutions: ["1K", "2K"],
  sizes: [],
  qualities: ["low", "medium"],
  outputFormats: ["PNG", "JPEG"],
  maxCount: 3,
  supportsStreamingProgress: false,
  sources: ["models.dev", "openrouter-images-api"],
};
const cleaned = api.normalizeImageSettings(
  { aspectRatio: "9:16", resolution: "4K", quality: "medium", outputFormat: "PNG", count: 8 },
  strictCaps,
);
assert.equal(cleaned.aspectRatio, undefined, "Unsupported aspectRatio must be stripped");
assert.equal(cleaned.resolution, undefined, "Unsupported resolution must be stripped");
assert.equal(cleaned.quality, "medium");
assert.equal(cleaned.outputFormat, "PNG");
assert.equal(cleaned.count, 3, "Count must clamp to model maxCount");
console.log("PASS normalizeImageSettings strips unsupported parameters and clamps count without hardcoding");

// 4. Local image-generation GGUF modality detection & clean display naming
const localModalities = api.resolveLocalModelModalities({
  name: "local-image:qwen-image-2.1-step90000-Q4_K_M",
  capabilities: ["image-generation"],
  inputModalities: ["text"],
  outputModalities: ["text"],
});
assert.deepEqual(localModalities.output, ["image"], "Image-gen capability must override default text output modality");
assert.equal(api.modelDisplayName("local-image:qwen-image-2.1-step90000-Q4_K_M"), "Qwen Image 2.1");
assert.equal(api.modelDisplayName("local-image:z-image-turbo-Q4_K_M"), "Z Image Turbo");
console.log("PASS local diffusion GGUF models report image-generation output modality and clean display names");

// 5. Subagent tool schema & coordinator instructions expose image-generation params & models
const props = api.spawnSubagentTool.function.parameters.properties;
for (const key of ["aspectRatio", "resolution", "size", "quality", "outputFormat", "imageCount"]) {
  assert.ok(props[key], `spawn_subagent schema missing ${key}`);
}
const subOptions = api.listSubagentModels({
  parentModel: "qwen3.5:9b",
  localModels: [
    { name: "qwen3.5:9b", capabilities: ["completion"] },
    { name: "gguf:z-image/z-image-turbo.gguf", capabilities: ["image-generation"] },
  ],
  apiConfig: {
    enabled: true,
    preset: "openai",
    baseUrl: "https://api.openai.com/v1",
    hasCredential: true,
    model: "gpt-image-2",
    models: ["gpt-image-2"],
    providers: {
      openai: {
        baseUrl: "https://api.openai.com/v1",
        hasCredential: true,
        model: "gpt-image-2",
        models: ["gpt-image-2"],
      },
    },
  },
  hardware: null,
  reserveRAMGB: 7,
});
assert.equal(subOptions.find((o) => o.id === "api:openai:gpt-image-2")?.isImageGenerator, true);
assert.equal(subOptions.find((o) => o.id === "gguf:z-image/z-image-turbo.gguf")?.isImageGenerator, true);
const inst = api.buildSubagentCoordinatorInstruction(subOptions, "qwen3.5:9b");
assert.ok(inst.includes("Available image-generation models"));
assert.ok(inst.includes("gpt-image-2"));
console.log("PASS subagent schema, model list, and coordinator instructions include image-generation models");

// 6. Gallery UI: live aspect-ratio placeholder, RTL for 16:9, vertical for 9:16, % vs Generating, tooltips
const rootEl = document.getElementById("root");
const root = createRoot(rootEl);

// 6a. 16:9 with 3 slots (2 with real %, 1 without %) -> dir-rtl + 3 badges with numbered tooltips
await act(async () => {
  root.render(
    React.createElement(api.GeneratedImageGallery, {
      generation: {
        active: true,
        model: "api:openai:gpt-image-2",
        prompt: "sunset mountains",
        aspectRatio: "16:9",
        count: 3,
        startedAt: Date.now(),
        slots: [
          { index: 0, status: "generating", percent: 25 },
          { index: 1, status: "generating", percent: 60 },
          { index: 2, status: "generating", percent: null },
        ],
      },
    }),
  );
});
const stage16 = rootEl.querySelector(".generated-image-stage.placeholder");
assert.ok(stage16, "Landscape placeholder must render");
assert.ok(stage16.classList.contains("orientation-landscape"));
assert.ok(rootEl.querySelector(".generated-image-progress-badges.dir-rtl"), "16:9 badges must flow right-to-left");
const badges16 = [...rootEl.querySelectorAll(".generated-image-badge")];
assert.equal(badges16.length, 3);
assert.equal(badges16[0].textContent, "25%");
assert.equal(badges16[1].textContent, "60%");
assert.ok(badges16[2].textContent.includes("#3"), "Slot without percent shows honest non-percent indicator");
assert.ok(badges16[0].getAttribute("data-tooltip").includes("1"));
assert.ok(badges16[1].getAttribute("data-tooltip").includes("2"));
assert.ok(badges16[2].getAttribute("data-tooltip").includes("3"));

// 6b. 9:16 portrait with 2 slots without % -> dir-vertical + center Generating label
await act(async () => {
  root.render(
    React.createElement(api.GeneratedImageGallery, {
      generation: {
        active: true,
        model: "api:xai:grok-imagine-image-2.0",
        prompt: "phone wallpaper",
        aspectRatio: "9:16",
        count: 2,
        startedAt: Date.now(),
        slots: [
          { index: 0, status: "generating", percent: null },
          { index: 1, status: "generating", percent: null },
        ],
      },
    }),
  );
});
assert.ok(rootEl.querySelector(".generated-image-stage.orientation-portrait"));
assert.ok(rootEl.querySelector(".generated-image-progress-badges.dir-vertical"), "Portrait badges must flow top-to-bottom");
assert.ok(rootEl.querySelector(".generated-image-center-status"), "Non-percent generation shows honest generating label");

// 6c. Single completed image -> NO thumbnail strip
const img1 = {
  id: "img-1",
  path: "chat/img-1.png",
  mimeType: "image/png",
  format: "PNG",
  width: 1024,
  height: 1024,
  model: "api:openai:gpt-image-2",
  prompt: "apple",
  createdAt: Date.now(),
};
await act(async () => {
  root.render(React.createElement(api.GeneratedImageGallery, { images: [img1] }));
});
assert.equal(rootEl.querySelector(".generated-image-thumbs"), null, "Single image must NOT show thumbnail strip");

// 6d. Multiple completed images with subagent provenance -> thumbnail strip + switching + subagent pill
const img2 = {
  ...img1,
  id: "img-2",
  path: "chat/img-2.png",
  subagent: { id: "sub-1", chatId: "sub-1", name: "Art Worker" },
};
const img1Sub = { ...img1, subagent: { id: "sub-1", chatId: "sub-1", name: "Art Worker" } };
let openedSubagent = "";
await act(async () => {
  root.render(
    React.createElement(api.GeneratedImageGallery, {
      images: [img1Sub, img2],
      onOpenSubagent: (id) => {
        openedSubagent = id;
      },
    }),
  );
});
const thumbs = [...rootEl.querySelectorAll(".generated-image-thumb")];
assert.equal(thumbs.length, 2, "Multiple images must show square thumbnails below");
assert.equal(thumbs[0].getAttribute("aria-selected"), "true");
await act(async () => {
  thumbs[1].click();
});
assert.equal(thumbs[1].getAttribute("aria-selected"), "true", "Clicking thumbnail switches active image");
const subPill = rootEl.querySelector(".generated-image-subagent-pill");
assert.ok(subPill && subPill.textContent.includes("Art Worker"));
await act(async () => {
  subPill.click();
});
assert.equal(openedSubagent, "sub-1", "Clicking subagent provenance pill opens subagent chat");

// 6e. ImageGenerationControls hides unverified parameters
await act(async () => {
  root.render(
    React.createElement(api.ImageGenerationControls, {
      model: "api:xai:grok-imagine-image-2.0",
      capabilities: {
        ...strictCaps,
        aspectRatios: [],
        sizes: [],
        resolutions: ["1k", "2k"],
        qualities: ["low", "medium"],
        outputFormats: ["PNG"],
        maxCount: 1,
      },
    }),
  );
});
const labels = [...rootEl.querySelectorAll(".image-gen-label")].map((el) => el.textContent);
assert.equal(labels.length, 2, "Only verified Resolution and Quality groups should render");

await act(async () => {
  root.unmount();
});
console.log("PASS GeneratedImageGallery & ImageGenerationControls UI behavior verified (RTL/vertical, tooltips, thumbnails, subagent pill)");

// 7. Static wiring assertions across Rust + Frontend
const catalogRs = fs.readFileSync("src-tauri/src/models_registry/catalog.rs", "utf8");
assert.ok(catalogRs.includes("extract_models_dev_image_caps") && catalogRs.includes('"images"'));
const convTsx = fs.readFileSync("src/components/app/ConversationMessages.tsx", "utf8");
assert.ok(convTsx.indexOf("<GeneratedImageGallery") > 0 && convTsx.indexOf("<GeneratedImageGallery") < convTsx.indexOf("<AssistantText"), "Images must render above assistant text");
const composerTsx = fs.readFileSync("src/components/composer/ChatComposer.tsx", "utf8");
assert.ok(composerTsx.includes("hideContextMeter") && composerTsx.includes("hideGenerationSpeed"));
console.log("PASS Rust catalog, ConversationMessages top-of-reply placement, and adaptive ChatComposer wiring verified");

// 8. Verify compact LocalModelsFolderCard (NO drag-and-drop), non-dismissible MissingComponentsBanner (no progress bar), DiffusionEngineModal (no progress bar, transferActivity %)
const root2 = createRoot(rootEl);
await act(async () => {
  root2.render(
    React.createElement(api.LocalModelsFolderCard, {
      onRefresh: () => {},
    }),
  );
});
assert.equal(rootEl.querySelector("[data-dropzone], input[type='file']"), null, "No drag-and-drop zone in LocalModelsFolderCard");
assert.equal(rootEl.querySelectorAll(".local-models-icon-btn").length, 2, "Compact folder + refresh icon buttons present");

await act(async () => {
  root2.render(
    React.createElement(api.MissingComponentsBanner, {
      model: "local-image:z-image-turbo",
      components: [
        { role: "vae", label: "VAE (ae.safetensors)", filename: "ae.safetensors", repo: "Comfy-Org/z_image_turbo", repoPath: "split_files/vae/ae.safetensors", sizeBytes: 335304388 },
        { role: "llm", label: "Text Encoder (qwen_3_4b.safetensors)", filename: "qwen_3_4b.safetensors", repo: "Comfy-Org/z_image_turbo", repoPath: "split_files/text_encoders/qwen_3_4b.safetensors", sizeBytes: 8044521216 },
      ],
      onInstalled: () => {},
    }),
  );
});
const compButtons = [...rootEl.querySelectorAll(".missing-components-banner button")];
assert.equal(rootEl.querySelectorAll(".missing-components-header button").length, 1, "Verified companions expose the Install action");
assert.equal(rootEl.querySelectorAll(".missing-components-list button").length, 2, "Every verified role supports explicit local file selection");
assert.equal(compButtons.length, 3, "Required banner is non-dismissible (install and local-file selection only)");
assert.equal(rootEl.querySelector("progress"), null, "MissingComponentsBanner must not duplicate a custom progress bar");
assert.equal(rootEl.querySelectorAll(".missing-components-list li").length, 2, "Must list every missing file");

await act(async () => {
  root2.render(React.createElement(api.MissingComponentsBanner, {
    model: "future-vision-model",
    components: [{role:"vision_projector",label:"Vision projector",filename:"mmproj",repo:"",repoPath:"",sizeBytes:0,localCandidate:"candidate.gguf"}],
    onInstalled() {},
  }));
});
assert.equal(rootEl.querySelector(".missing-components-header .primary"), null, "Unverified companion never offers download");
assert.equal(rootEl.querySelectorAll(".missing-components-header button").length, 1, "Unresolved source may be rechecked");
assert.equal(rootEl.querySelectorAll(".missing-components-list button").length, 2, "Explicit candidate confirmation and file chooser are available");
assert(rootEl.textContent.includes("candidate.gguf"));
globalThis.viewerCalls = [];
await act(async () => {rootEl.querySelector(".missing-components-list button").click();});
assert(globalThis.viewerCalls.some(c=>c.cmd==="select_local_model_component" && c.payload.role==="vision_projector" && c.payload.path===null));
console.log("PASS unresolved vision source has no download, supports retry and explicit candidate selection");

let modalClosed = false;
let modalInstalled = false;
await act(async () => {
  root2.render(
    React.createElement(api.DiffusionEngineModal, {
      open: true,
      installing: false,
      percent: null,
      error: "",
      onInstall: () => { modalInstalled = true; },
      onClose: () => { modalClosed = true; },
    }),
  );
});
const modalButtons = [...rootEl.querySelectorAll(".diffusion-engine-actions button")];
assert.equal(modalButtons.length, 2, "DiffusionEngineModal must have Close and Install buttons");
assert.equal(rootEl.querySelector("progress"), null, "DiffusionEngineModal must not duplicate a custom progress bar");
await act(async () => { modalButtons[0].click(); modalButtons[1].click(); });
assert.ok(modalClosed && modalInstalled);

// Active download state shows inline percent text without a progress bar
await act(async () => {
  root2.render(
    React.createElement(api.DiffusionEngineModal, {
      open: true,
      installing: true,
      percent: 42,
      error: "",
      onInstall: () => {},
      onClose: () => {},
    }),
  );
});
assert.equal(rootEl.querySelector("progress"), null);
assert.ok(rootEl.querySelector(".diffusion-engine-status")?.textContent.includes("42%"));
await act(async () => { root2.unmount(); });

const pickerTsx = fs.readFileSync("src/components/composer/ModelPicker.tsx", "utf8");
assert.ok(pickerTsx.includes("missing_components") && pickerTsx.includes("needsSdEngine"), "ModelPicker must disable local image models when diffusion engine or files are missing");
assert.ok(pickerTsx.includes("!isImageGen"), "ModelPicker must hide LLM speed/hardware badges for image models");
const setupTsx = fs.readFileSync("src/components/models/ModelSetup.tsx", "utf8");
assert.ok(setupTsx.includes("useSdRuntimeStatus"), "ModelSetup must include diffusion engine installer beside llama-server");
const sdEngineTs = fs.readFileSync("src/lib/sdEngine.ts", "utf8");
assert.ok(sdEngineTs.includes('beginTransfer(\n    "engine"') || sdEngineTs.includes('beginTransfer("engine"'), "Diffusion installs must route through transferActivity");
const downloadsTsx = fs.readFileSync("src/components/models/DownloadsCenter.tsx", "utf8");
assert.ok(downloadsTsx.includes("isSdEngineTransfer") && downloadsTsx.includes("isModelComponentsTransfer"), "DownloadsCenter must control diffusion & component downloads");
const storageRs = fs.readFileSync("src-tauri/src/storage.rs", "utf8");
assert.ok(storageRs.includes('"cosmocode.image-settings.v1"') && storageRs.includes('"engine"'), "storage.rs allowlist must accept image settings and engine transfers");
const imageParamsRs = fs.readFileSync("src-tauri/src/models_registry/image_params.rs", "utf8");
assert.ok(imageParamsRs.includes('"resolutions": []') && imageParamsRs.includes('"qualities": []'), "local_sd_image_capabilities must not fabricate unsupported resolutions or quality presets");
const catalogTsx = fs.readFileSync("src/components/models/ModelCatalog.tsx", "utf8");
assert.ok(!catalogTsx.includes("onOpenEngineSettings") && !catalogTsx.includes("useSdRuntimeStatus") && catalogTsx.includes("LocalModelsFolderCard") && setupTsx.includes("sd.install()"), "ModelCatalog retains the compact folder button; runtime installation belongs exclusively in Computer & context");
// Embedded viewer opens from the real shared gallery, not a synthetic stand-in.
const viewerRoot = createRoot(rootEl);
const viewerImages = [0,1].map(i => ({id:'viewer-'+i,path:'chat/image-'+i+'.png',mimeType:'image/png',format:'PNG',model:'fixture',prompt:'Fixture image',createdAt:i}));
globalThis.viewerCalls=[];
await act(async()=>viewerRoot.render(React.createElement(api.GeneratedImageGallery,{images:viewerImages})));
await act(async()=>rootEl.querySelector('.generated-image-main-btn').click());
const viewer=()=>document.querySelector('.image-viewer');
assert(viewer(),'Gallery click must open embedded viewer');
assert.equal(viewer().getAttribute('role'),'dialog');assert.equal(viewer().querySelector('output').textContent,'100%');
assert(![...viewer().querySelectorAll('.image-viewer-actions button')].find(button=>button.getAttribute('aria-label')==='Mini editor').disabled);
await act(async()=>{const event=new window.Event('wheel',{bubbles:true,cancelable:true});Object.defineProperty(event,'deltaY',{value:-100});viewer().querySelector('.image-viewer-canvas').dispatchEvent(event);});
assert.equal(viewer().querySelector('output').textContent,'110%');
await act(async()=>viewer().querySelector('.image-viewer-next').click());assert.equal(viewer().querySelector('output').textContent,'100%');
await act(async()=>viewer().querySelector('.image-viewer-actions button').click());
assert(globalThis.viewerCalls.some(c=>c.cmd==='reveal_generated_image'&&c.payload.path==='chat/image-1.png'));
assert(!globalThis.viewerCalls.some(c=>c.cmd==='open_external_attachment'));
await act(async()=>{const event=new window.Event('keydown',{bubbles:true});Object.defineProperty(event,'key',{value:'Escape'});viewer().dispatchEvent(event);});
assert.equal(viewer(),null);await act(async()=>viewerRoot.unmount());
console.log('PASS actual gallery viewer: open, wheel zoom, navigation/reset, active editor, safe folder reveal, Escape');
fs.rmSync(outDir, { recursive: true, force: true });
console.log("PASS compact folder icon, DownloadsCenter routing, non-fabricated local params, storage allowlist, and gated ModelPicker verified");
