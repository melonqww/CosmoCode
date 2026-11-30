import { useEffect, useRef } from "react";
import type { VoiceController } from "./VoiceInput";
import { t } from "../i18n";
export function VoiceWaveform({ voice }: { voice: VoiceController }) {
  const canvas = useRef<HTMLCanvasElement>(null),
    history = useRef<number[]>([]);
  const active = voice.phase === "recording" || voice.phase === "transcribing";
  useEffect(() => {
    if (voice.phase !== "recording") return;
    const element = canvas.current;
    if (!element) return;
    const context = element.getContext("2d");
    if (!context) return;
    history.current = [];
    let width = 0,
      height = 0,
      frame = 0,
      last = 0,
      sampleElapsed = 0,
      smoothed = 0;
    const spacing = 6,
      sampleInterval = 150;
    const data = new Float32Array(256),
      reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const resize = () => {
      const bounds = element.getBoundingClientRect(),
        ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = bounds.width;
      height = bounds.height;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    const color = getComputedStyle(element).color;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      // Render at the display refresh rate; clamp pauses so returning to the app cannot jump the wave.
      const elapsed = last ? Math.min(50, Math.max(0, now - last)) : 0;
      last = now;
      const analyser = voice.getAnalyser();
      let rms = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(data);
        for (const value of data) rms += value * value;
        rms = Math.sqrt(rms / data.length);
      }
      const amplitude = Math.pow(Math.min(1, rms * 7), 0.65);
      // Time-based smoothing stays consistent on fast and slow displays, with a gentler decay.
      const response = amplitude > smoothed ? 150 : 330;
      smoothed += (amplitude - smoothed) * (1 - Math.exp(-elapsed / response));
      sampleElapsed += elapsed;
      while (sampleElapsed >= sampleInterval) {
        history.current.push(smoothed);
        const capacity = Math.ceil(width / spacing) + 2;
        if (history.current.length > capacity) history.current.splice(0, history.current.length - capacity);
        sampleElapsed -= sampleInterval;
      }
      context.clearRect(0, 0, width, height);
      context.strokeStyle = color;
      context.lineWidth = 2.5;
      context.lineCap = "round";
      const shift = reduced ? 0 : (sampleElapsed / sampleInterval) * spacing,
        slots = Math.ceil(width / spacing);
      for (let i = 0; i < slots + 1; i++) {
        const index = history.current.length - slots + i;
        const level = index >= 0 ? (history.current[index] ?? 0) : 0;
        const x = i * spacing + spacing / 2 - shift;
        const size = 2 + level * Math.max(0, height - 12);
        context.beginPath();
        context.moveTo(x, height / 2 - size / 2);
        context.lineTo(x, height / 2 + size / 2);
        context.stroke();
      }
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [voice.phase, voice.getAnalyser]);
  return (
    <div
      className={
        "voice-waveform " + (active ? "visible" : "") + (voice.phase === "transcribing" ? " processing" : "")
      }
      aria-hidden={!active}
    >
      <canvas ref={canvas} aria-label={t("Уровень звука микрофона")} />
      {voice.phase === "transcribing" && (
        <span className="voice-processing-label">{t("Распознаём речь…")}</span>
      )}
    </div>
  );
}
