import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getApiSpeechTarget } from "./localInference";
import { t } from "../i18n";
export type Phase = "idle" | "permission" | "starting" | "recording" | "transcribing";
type Status = { runtimeReady: boolean; modelReady: boolean; microphoneAllowed: boolean; busy?: boolean };
type Capture = {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  node: AudioWorkletNode;
  gain: GainNode;
  analyser: AnalyserNode;
  receiveText: (text: string) => void;
  chunks: Float32Array[];
  samples: number;
  loudSamples: number;
  started: number;
  flush?: () => void;
};
const errors: Record<string, string> = {
  speech_permission: "Не удалось разрешить доступ к микрофону. Попробуйте ещё раз.",
  speech_runtime: "Не удалось запустить голосовой ввод. Переустановите приложение.",
  speech_model: "Сначала установите модель распознавания в настройках моделей.",
  speech_download: "Не удалось скачать модель распознавания. Проверьте интернет и попробуйте ещё раз.",
  speech_storage: "Не удалось сохранить запись. Проверьте свободное место на диске.",
  speech_checksum: "Загрузка повреждена. Попробуйте скачать модель ещё раз.",
  speech_busy: "Голосовой ввод уже занят. Попробуйте через несколько секунд.",
  speech_timeout: "Распознавание заняло слишком много времени. Попробуйте более короткую запись.",
  speech_empty: "Запись слишком короткая или в ней не обнаружена речь. Запишите сообщение ещё раз.",
  speech_audio: "Не удалось прочитать запись. Попробуйте ещё раз.",
  speech_transcription: "Не удалось распознать речь. Попробуйте ещё раз.",
};
function errorMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError")
      return t("Разрешите доступ к микрофону, чтобы диктовать сообщения.");
    if (error.name === "NotFoundError") return t("Микрофон не найден. Подключите его и попробуйте ещё раз.");
    if (error.name === "NotReadableError") return t("Микрофон занят другим приложением или недоступен.");
  }
  const raw = (error instanceof Error ? error.message : String(error ?? "")).trim();
  if (raw && errors[raw]) return t(errors[raw]);
  if (raw && !/^speech_[a-z_]+$/i.test(raw)) return raw;
  return t("Не удалось включить голосовой ввод. Попробуйте ещё раз.");
}
function wav(chunks: Float32Array[], count: number, rate: number) {
  const joined = new Float32Array(count);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  const length = Math.floor((count * 16000) / rate);
  const bytes = new Uint8Array(44 + length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const start = Math.floor((i * rate) / 16000),
      end = Math.max(start + 1, Math.floor(((i + 1) * rate) / 16000));
    let value = 0;
    for (let j = start; j < Math.min(end, count); j++) value += joined[j];
    value = Math.max(-1, Math.min(1, value / (end - start)));
    view.setInt16(44 + i * 2, value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), true);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function useVoiceInput(
  onText: (text: string) => void,
  onBusyChange: (busy: boolean) => void,
  disabled: boolean,
  chatKey: string,
  onConfigure?: () => void,
) {
  const [phase, setPhase] = useState<Phase>("idle"),
    [status, setStatus] = useState<Status | null>(null),
    [error, setError] = useState(""),
    [seconds, setSeconds] = useState(0);
  const phaseRef = useRef<Phase>("idle"),
    capture = useRef<Capture | null>(null),
    operation = useRef<string | null>(null),
    generation = useRef(0),
    mounted = useRef(false),
    callbacks = useRef({ onText, onBusyChange, onConfigure });
  callbacks.current = { onText, onBusyChange, onConfigure };
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const refreshStatus = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    setError("");
    try {
      const value = await invoke<Status>("speech_status");
      if (mounted.current) setStatus(value);
      return value;
    } catch {
      if (mounted.current) setError(t("Не удалось проверить готовность голосового ввода."));
    } finally {
      checkingRef.current = false;
      if (mounted.current) setChecking(false);
    }
  }, []);
  const change = useCallback((value: Phase) => {
    phaseRef.current = value;
    if (mounted.current) setPhase(value);
    callbacks.current.onBusyChange(value === "starting" || value === "recording" || value === "transcribing");
  }, []);
  const release = useCallback(() => {
    const current = capture.current;
    capture.current = null;
    if (current) {
      current.flush?.();
      current.stream.getTracks().forEach((track) => track.stop());
      current.node.port.onmessage = null;
      current.node.disconnect();
      current.source.disconnect();
      current.analyser.disconnect();
      current.gain.disconnect();
      void current.context.close().catch(() => {});
    }
  }, []);
  const cancel = useCallback(() => {
    generation.current++;
    const id = operation.current;
    operation.current = null;
    if (id) void invoke("cancel_speech", { id }).catch(() => {});
    release();
    change("idle");
  }, [release, change]);
  useEffect(() => {
    mounted.current = true;
    void refreshStatus();
    window.addEventListener("cosmocode-speech-changed", refreshStatus);
    return () => {
      mounted.current = false;
      window.removeEventListener("cosmocode-speech-changed", refreshStatus);
      cancel();
    };
  }, [cancel, refreshStatus]);
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);
  useEffect(() => {
    cancel();
  }, [chatKey, cancel]);
  const finish = useCallback(async () => {
    if (phaseRef.current !== "recording") return;
    const current = capture.current;
    if (!current) return;
    const token = generation.current;
    const id = crypto.randomUUID();
    operation.current = id;
    change("transcribing");
    try {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 350);
        current.flush = () => {
          clearTimeout(timeout);
          resolve();
        };
        current.node.port.postMessage("flush");
      });
      if (token !== generation.current) return;
      const count = current.samples,
        rate = current.context.sampleRate,
        chunks = current.chunks,
        loud = current.loudSamples;
      release();
      if (count < rate * 0.3 || loud < rate * 0.12) throw "speech_empty";
      const audioBytes = wav(chunks, count, rate);
      const apiSpeech = getApiSpeechTarget();
      const text = apiSpeech
        ? await invoke<string>("api_transcribe_speech", {
            baseUrl: apiSpeech.baseUrl,
            providerId: apiSpeech.providerId,
            model: apiSpeech.model,
            audio: audioBytes,
          })
        : await invoke<string>("transcribe_speech", { id, audio: audioBytes });
      if (mounted.current && token === generation.current) current.receiveText(text);
    } catch (reason) {
      if (mounted.current && token === generation.current && String(reason) !== "speech_cancelled")
        setError(errorMessage(reason));
    } finally {
      if (token === generation.current) {
        release();
        operation.current = null;
        change("idle");
      }
    }
  }, [change, release]);
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      const current = capture.current;
      if (!current) return;
      const elapsed = Math.floor((performance.now() - current.started) / 1000);
      setSeconds(elapsed);
      if (elapsed >= 120) void finishRef.current();
    }, 250);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === "idle") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [phase, cancel]);
  const start = useCallback(
    async (approved = false) => {
      if (disabled || phaseRef.current !== "idle") return;
      const token = ++generation.current;
      const available = await refreshStatus();
      if (!available || !mounted.current || token !== generation.current) return;
      setError("");
      setSeconds(0);
      const apiSpeech = getApiSpeechTarget();
      if (!apiSpeech && (!available.runtimeReady || !available.modelReady || available.busy)) {
        callbacks.current.onConfigure?.();
        return;
      }
      if (!available.microphoneAllowed && !approved) {
        change("permission");
        return;
      }
      change("starting");
      let stream: MediaStream | null = null,
        context: AudioContext | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (token !== generation.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        try {
          context = new AudioContext({ sampleRate: 16000 });
        } catch {
          context = new AudioContext();
        }
        await context.audioWorklet.addModule(new URL("voice-capture.js", document.baseURI).href);
        await context.resume();
        if (token !== generation.current) {
          stream.getTracks().forEach((track) => track.stop());
          await context.close();
          return;
        }
        const node = new AudioWorkletNode(context, "cosmocode-voice-capture"),
          source = context.createMediaStreamSource(stream),
          gain = context.createGain(),
          analyser = context.createAnalyser();
        gain.gain.value = 0;
        analyser.fftSize = 256;
        const current: Capture = {
          stream,
          context,
          node,
          source,
          gain,
          analyser,
          receiveText: callbacks.current.onText,
          chunks: [],
          samples: 0,
          loudSamples: 0,
          started: performance.now(),
        };
        capture.current = current;
        node.port.onmessage = (event) => {
          if (event.data.flushed) {
            current.flush?.();
            return;
          }
          const samples = event.data.samples as Float32Array | undefined;
          if (!samples || capture.current !== current) return;
          const remaining = Math.max(0, Math.floor(current.context.sampleRate * 120) - current.samples);
          if (!remaining) return;
          const chunk = samples.length > remaining ? samples.slice(0, remaining) : samples;
          current.chunks.push(chunk);
          current.samples += chunk.length;
          for (const sample of chunk) if (Math.abs(sample) > 0.01) current.loudSamples++;
        };
        source.connect(analyser);
        analyser.connect(node);
        node.connect(gain);
        gain.connect(context.destination);
        change("recording");
      } catch (reason) {
        stream?.getTracks().forEach((track) => track.stop());
        if (context && context.state !== "closed") void context.close().catch(() => {});
        if (mounted.current && token === generation.current) {
          release();
          setError(errorMessage(reason));
          change("idle");
        }
      }
    },
    [disabled, change, release, refreshStatus],
  );
  const grantPermission = useCallback(async () => {
    if (phaseRef.current !== "permission" || disabled) return;
    const token = generation.current;
    change("starting");
    try {
      await invoke("allow_microphone_access");
      if (!mounted.current || token !== generation.current) return;
      setStatus((current) => (current ? { ...current, microphoneAllowed: true } : current));
      change("idle");
      await start(true);
    } catch (reason) {
      if (mounted.current && token === generation.current) {
        setError(errorMessage(reason));
        change("idle");
      }
    }
  }, [change, disabled, start]);
  const getAnalyser = useCallback(() => capture.current?.analyser ?? null, []);
  return {
    phase,
    status,
    apiReady: Boolean(getApiSpeechTarget()),
    checking,
    refreshStatus,
    error,
    seconds,
    start,
    finish,
    cancel,
    grantPermission,
    getAnalyser,
    dismissError: () => setError(""),
  };
}
