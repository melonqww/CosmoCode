import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
export type CompletionSoundPreference = { enabled: boolean; id: string; volume?: number };
export type CustomCompletionSound = { id: string; name: string };
export const defaultCompletionSound: CompletionSoundPreference = { enabled: true, id: "soft", volume: 100 };
export const completionSoundVolume = (volume: unknown) =>
  typeof volume === "number" && Number.isFinite(volume)
    ? Math.max(0, Math.min(200, Math.round(volume)))
    : 100;
export const playCompletionSound = (id: string, preview = false, volume?: number) =>
  invoke<void>("play_completion_sound", { id, preview, volume: completionSoundVolume(volume) });
export const stopCompletionSound = () => invoke<void>("stop_completion_sound");
export const listCompletionSounds = () => invoke<CustomCompletionSound[]>("completion_sounds");
export const removeCompletionSound = (id: string) => invoke<void>("remove_completion_sound", { id });
export function encodeCompletionWav(samples: Float32Array): Uint8Array {
  if (!samples.length || samples.length > 22050 * 5)
    throw new Error(t("Выберите звук длительностью до 5 секунд."));
  const bytes = new Uint8Array(44 + samples.length * 2),
    view = new DataView(bytes.buffer);
  const text = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[offset + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 22050, true);
  view.setUint32(28, 44100, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let peak = 0;
  for (const s of samples) {
    if (!Number.isFinite(s)) throw new Error(t("Не удалось прочитать звук."));
    peak = Math.max(peak, Math.abs(s));
  }
  const gain = peak > 0.5 ? 0.5 / peak : 1,
    fade = Math.max(1, Math.min(220, Math.floor(samples.length / 2)));
  for (let i = 0; i < samples.length; i++)
    view.setInt16(
      44 + i * 2,
      Math.round(samples[i] * gain * Math.min(1, i / fade, (samples.length - 1 - i) / fade) * 32767),
      true,
    );
  return bytes;
}
async function duration(file: File): Promise<number> {
  const url = URL.createObjectURL(file),
    audio = new Audio();
  try {
    return await new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => finish(new Error(t("Не удалось прочитать звук."))), 10000);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        audio.onloadedmetadata = null;
        audio.onerror = null;
        error ? reject(error) : resolve(audio.duration);
      };
      audio.onloadedmetadata = () => finish();
      audio.onerror = () => finish(new Error(t("Не удалось прочитать звук.")));
      audio.preload = "metadata";
      audio.src = url;
    });
  } finally {
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}
async function prepareCompletionSound(file: File): Promise<string> {
  if (!/\.(wav|mp3|ogg|m4a)$/i.test(file.name) || file.size > 5 * 1024 * 1024)
    throw new Error(t("WAV, MP3, OGG или M4A, до 5 МБ и 5 секунд."));
  const seconds = await duration(file);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 5)
    throw new Error(t("Выберите звук длительностью до 5 секунд."));
  const decoder = new OfflineAudioContext(1, 1, 22050);
  let decoded: AudioBuffer;
  try {
    decoded = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(t("Не удалось прочитать звук."));
  }
  if (decoded.duration > 5) throw new Error(t("Выберите звук длительностью до 5 секунд."));
  const context = new OfflineAudioContext(1, decoded.length, 22050);
  const source = context.createBufferSource();
  source.buffer = decoded;
  source.connect(context.destination);
  source.start();
  const rendered = await context.startRendering(),
    bytes = encodeCompletionWav(rendered.getChannelData(0));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
export async function importCompletionSound(file: File): Promise<CustomCompletionSound> {
  return invoke("import_completion_sound", {
    name: Array.from(file.name.replace(/\.[^.]+$/, ""))
      .slice(0, 75)
      .join(""),
    data: await prepareCompletionSound(file),
  });
}
export async function updateCompletionSound(
  id: string,
  name: string,
  file?: File,
): Promise<CustomCompletionSound> {
  const trimmed = name.trim();
  if (!trimmed || Array.from(trimmed).length > 75)
    throw new Error(t("Название должно содержать от 1 до 75 символов."));
  return invoke("update_completion_sound", {
    id,
    name: trimmed,
    data: file ? await prepareCompletionSound(file) : null,
  });
}
