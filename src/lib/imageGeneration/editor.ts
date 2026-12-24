import {applyCutout,type ImageCutout} from "./cutout";
// Local deterministic pixel pipeline, shared by the editor and browser regression fixture.
export type ImageEdit = { cutout?: ImageCutout; rotation: number; flipX: boolean; flipY: boolean; x: number; y: number; cropWidth: number; cropHeight: number; width: number; height: number; brightness: number; contrast: number; saturation: number };
export type ImageExportFormat = "png" | "jpeg" | "webp";
export function initialImageEdit(width: number, height: number): ImageEdit {
  return { rotation: 0, flipX: false, flipY: false, x: 0, y: 0, cropWidth: 100, cropHeight: 100, width, height, brightness: 100, contrast: 100, saturation: 100 };
}
export function validateImageEdit(e: ImageEdit) {
  if (Object.values(e).some(v => typeof v === "number" && !Number.isFinite(v)) || ![0,90,180,270].includes(e.rotation) || e.width < 1 || e.height < 1 || e.width > 8192 || e.height > 8192 || e.width * e.height > 32_000_000 || !Number.isInteger(e.width) || !Number.isInteger(e.height) || e.x < 0 || e.y < 0 || e.cropWidth <= 0 || e.cropHeight <= 0 || e.x+e.cropWidth > 100.001 || e.y+e.cropHeight > 100.001 || [e.brightness,e.contrast,e.saturation].some(v => v<0 || v>200)) throw new Error("Invalid image edit");
}
export function undoImageEdit(history: ImageEdit[], current: ImageEdit): {history: ImageEdit[]; current: ImageEdit} {
  return history.length ? { history: history.slice(0,-1), current: history[history.length-1] } : {history,current};
}
export function renderImageEdit(image: HTMLImageElement, e: ImageEdit, background?:HTMLImageElement|null, previewMaxSide?:number): HTMLCanvasElement {
  validateImageEdit(e);
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth*image.naturalHeight > 32_000_000) throw new Error("Image is too large or unavailable");
  const sourceScale = previewMaxSide ? Math.min(1,previewMaxSide/Math.max(image.naturalWidth,image.naturalHeight)) : 1;
  const sw=Math.max(1,Math.round(image.naturalWidth*sourceScale)),sh=Math.max(1,Math.round(image.naturalHeight*sourceScale));
  const rotated = document.createElement("canvas");
  const quarter = e.rotation%180 !== 0;
  rotated.width = quarter ? sh : sw;
  rotated.height = quarter ? sw : sh;
  const r=rotated.getContext("2d"); if(!r) throw new Error("Canvas is unavailable");
  r.translate(rotated.width/2,rotated.height/2); r.rotate(e.rotation*Math.PI/180); r.scale(e.flipX?-1:1,e.flipY?-1:1);
  r.drawImage(e.cutout?applyCutout(image,e.cutout,background,previewMaxSide):image,-sw/2,-sh/2,sw,sh);
  const outputScale=previewMaxSide?Math.min(1,previewMaxSide/Math.max(e.width,e.height)):1;
  const out=document.createElement("canvas");out.width=Math.max(1,Math.round(e.width*outputScale));out.height=Math.max(1,Math.round(e.height*outputScale));
  const c=out.getContext("2d");if(!c) throw new Error("Canvas is unavailable");
  c.filter=`brightness(${e.brightness}%) contrast(${e.contrast}%) saturate(${e.saturation}%)`;
  c.drawImage(rotated,rotated.width*e.x/100,rotated.height*e.y/100,rotated.width*e.cropWidth/100,rotated.height*e.cropHeight/100,0,0,out.width,out.height);
  return out;
}
export function encodeEditedImage(canvas: HTMLCanvasElement, format: ImageExportFormat, quality: number): string {
  if (!Number.isFinite(quality) || quality<0.1 || quality>1) throw new Error("Invalid export quality");
  let source=canvas;
  if(format === "jpeg") { source=document.createElement("canvas");source.width=canvas.width;source.height=canvas.height;const c=source.getContext("2d");if(!c)throw new Error("Canvas is unavailable");c.fillStyle="#fff";c.fillRect(0,0,source.width,source.height);c.drawImage(canvas,0,0); }
  const url=source.toDataURL(`image/${format}`,quality);
  if(!url.startsWith(`data:image/${format};base64,`)) throw new Error("Export format is unavailable");
  return url;
}
