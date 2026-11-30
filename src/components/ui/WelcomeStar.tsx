import { useEffect, useId, useRef, useSyncExternalStore, type PointerEvent } from "react";

import { t } from "../../i18n";
import { useTranslation } from "react-i18next";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotionPreference(onChange: () => void) {
  const preference = window.matchMedia(reducedMotionQuery);
  preference.addEventListener("change", onChange);
  return () => preference.removeEventListener("change", onChange);
}
function prefersReducedMotion() {
  return window.matchMedia(reducedMotionQuery).matches;
}
// Vector silhouette and A-shaped opening traced from the supplied brand reference.
const starPath =
  "M62.3 21.4Q62.5 20.3 63.2 21.5C73 35 74 51 83 58C91 63 101 62 108 62.2Q109 62.3 108.2 63C100 69 89 71 78 74C66 81 64 86 64.4 102.5Q64.3 103.4 63.5 102.4C56 92 54 80 49 74C43 64 37 63 20.4 63Q19.1 63 20.3 62C35 52 54 57 60 40C62.2 34 62.3 27 62.3 21.4Z M49 74L61.5 50Q63.3 47.3 65 50L78 74C65 64.5 61 64 49 74Z";

export function WelcomeStar() {
  useTranslation();
  const id = useId();
  const reducedMotion = useSyncExternalStore(subscribeMotionPreference, prefersReducedMotion, () => true);
  const tiltRef = useRef<HTMLDivElement>(null);
  const spinRef = useRef<HTMLButtonElement>(null);
  const motion = useRef({ angle: 0, target: 0, velocity: 0, frame: 0 });
  useEffect(() => {
    if (reducedMotion) {
      cancelAnimationFrame(motion.current.frame);
      motion.current.frame = 0;
      motion.current.angle = 0;
      motion.current.target = 0;
      motion.current.velocity = 0;
      if (spinRef.current) spinRef.current.style.transform = "rotate(0deg)";
    }
    return () => {
      cancelAnimationFrame(motion.current.frame);
      motion.current.frame = 0;
    };
  }, [reducedMotion]);
  function spin() {
    if (reducedMotion) return;
    const state = motion.current;
    state.target += 360;
    state.velocity = Math.min(2400, state.velocity + 180);
    if (state.frame) return;
    let previous = performance.now();
    const tick = (now: number) => {
      const delta = Math.min((now - previous) / 1000, 0.04);
      previous = now;
      state.velocity += (state.target - state.angle) * 16 * delta;
      state.velocity *= Math.exp(-8 * delta);
      state.angle += Math.min(2400, state.velocity) * delta;
      if (Math.abs(state.target - state.angle) < 0.2 && Math.abs(state.velocity) < 1) {
        state.angle = state.target;
        state.velocity = 0;
        state.frame = 0;
        if (spinRef.current) spinRef.current.style.transform = `rotate(${state.angle}deg)`;
        return;
      }
      if (spinRef.current) spinRef.current.style.transform = `rotate(${state.angle}deg)`;
      state.frame = requestAnimationFrame(tick);
    };
    state.frame = requestAnimationFrame(tick);
  }
  function trackCursor(event: PointerEvent<HTMLDivElement>) {
    if (reducedMotion || event.pointerType === "touch") return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height) * 2 - 1));
    if (tiltRef.current)
      tiltRef.current.style.transform = `translate3d(${x * 2}px, ${y * 2}px, 6px) rotateX(${-y * 24}deg) rotateY(${x * 24}deg)`;
  }
  function releaseCursor() {
    if (tiltRef.current) tiltRef.current.style.transform = "translate3d(0, 0, 0) rotateX(0deg) rotateY(0deg)";
  }
  const gradientId = id + "-star-color";
  const shimmerId = id + "-star-shimmer";
  const clipId = id + "-star-clip";
  return (
    <div
      className="welcome-star-interactive"
      onPointerMove={trackCursor}
      onPointerLeave={releaseCursor}
      onPointerCancel={releaseCursor}
    >
      <div ref={tiltRef} className="welcome-star-tilt">
        <button
          ref={spinRef}
          type="button"
          className="welcome-star-spin"
          onClick={spin}
          aria-label={t("Покрутить логотип CosmoCode")}
        >
          <svg className="welcome-star" viewBox="0 0 128 128" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id={gradientId} x1="40" y1="30" x2="79" y2="98" gradientUnits="userSpaceOnUse">
                <stop stopColor="#fff0cc" />
                <stop offset="1" stopColor="#f4dfae" />
              </linearGradient>
              <linearGradient id={shimmerId}>
                <stop stopColor="#fff8e7" stopOpacity="0" />
                <stop offset=".35" stopColor="#fff8e7" stopOpacity=".35" />
                <stop offset=".5" stopColor="#ffffff" stopOpacity="1" />
                <stop offset=".65" stopColor="#fff8e7" stopOpacity=".35" />
                <stop offset="1" stopColor="#fff8e7" stopOpacity="0" />
              </linearGradient>

              <clipPath id={clipId}>
                <path d={starPath} clipRule="evenodd" />
              </clipPath>
            </defs>

            <path d={starPath} fillRule="evenodd" fill={"url(#" + gradientId + ")"} />
            <g clipPath={"url(#" + clipId + ")"}>
              <path fill="#e8bd69" d="M63 21C78 40 75 58 69 69L78 74L88 57L75 31Z" />
              <path fill="#e46b50" d="M70 34C78 54 80 61 95 62L111 62L106 72L78 74C72 65 75 48 70 34Z" />
              <path fill="#e46b50" d="M78 74C65 66 55 77 60 92L65 106C63 90 65 81 78 74Z" />
            </g>
            <g clipPath={"url(#" + clipId + ")"}>
              <rect
                className="welcome-star-shimmer"
                x="-38"
                y="14"
                width="37"
                height="104"
                fill={"url(#" + shimmerId + ")"}
                transform="rotate(-24 64 64)"
              />
            </g>
          </svg>
        </button>
      </div>
    </div>
  );
}
