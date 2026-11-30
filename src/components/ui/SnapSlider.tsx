import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent,
} from "react";

export function SnapSlider({
  value,
  min,
  max,
  marks,
  label,
  onChange,
  disabledMarks = [],
  onUnavailable,
  deferCommit = false,
}: {
  deferCommit?: boolean;
  value: number;
  min: number;
  max: number;
  marks: number[];
  label: string;
  onChange: (value: number) => void;
  disabledMarks?: number[];
  onUnavailable?: () => void;
}) {
  const span = Math.max(1, max - min);
  const railRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const currentMark = useRef(value);
  const grabOffset = useRef(0);
  const latestValue = useRef(value);
  latestValue.current = value;
  const commitFrame = useRef(0);
  useEffect(
    () => () => {
      if (commitFrame.current) cancelAnimationFrame(commitFrame.current);
    },
    [],
  );
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState(() => ((value - min) / span) * 100);
  const [railWidth, setRailWidth] = useState(0);

  useEffect(() => {
    if (!dragging.current) {
      currentMark.current = value;
      setPosition(((value - min) / span) * 100);
    }
  }, [value, min, max, isDragging]);
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const observer = new ResizeObserver(([entry]) => setRailWidth(entry.contentRect.width));
    observer.observe(rail);
    return () => observer.disconnect();
  }, []);

  function readPosition(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = railRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return position;
    return ((event.clientX - rect.left - 14) / Math.max(1, rect.width - 28)) * 100;
  }
  function thumbPosition(percent: number) {
    return 14 + (Math.max(0, railWidth - 28) * percent) / 100;
  }
  function choosePosition(percent: number) {
    if (max <= min) {
      setPosition(0);
      return;
    }
    const raw = min + ((max - min) * Math.max(0, Math.min(100, percent))) / 100;
    const target = marks.reduce(
      (best, mark) => (Math.abs(mark - raw) < Math.abs(best - raw) ? mark : best),
      marks[0],
    );
    if (disabledMarks.includes(target)) {
      setPosition(((currentMark.current - min) / span) * 100);
      onUnavailable?.();
      return;
    }
    setPosition(((target - min) / span) * 100);
    if (currentMark.current !== target) {
      currentMark.current = target;
      if (!deferCommit || !dragging.current) {
        onChange(target);
        if (deferCommit) {
          if (commitFrame.current) cancelAnimationFrame(commitFrame.current);
          commitFrame.current = requestAnimationFrame(() => {
            commitFrame.current = 0;
            if (!dragging.current && latestValue.current !== target) {
              currentMark.current = latestValue.current;
              setPosition(((latestValue.current - min) / (max - min)) * 100);
            }
          });
        }
      }
    }
  }
  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || max <= min) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const thumb = event.currentTarget.querySelector(".snap-slider-thumb")?.getBoundingClientRect();
    const grabbedThumb = !!thumb && event.clientX >= thumb.left && event.clientX <= thumb.right;
    grabOffset.current = grabbedThumb ? readPosition(event) - position : 0;
    dragging.current = true;
    setIsDragging(true);

    if (!grabbedThumb) choosePosition(readPosition(event));
  }
  function finishDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    if (event.type !== "pointercancel") choosePosition(readPosition(event) - grabOffset.current);
    if (deferCommit && event.type !== "pointercancel" && currentMark.current !== value)
      onChange(currentMark.current);
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    setIsDragging(false);
  }
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (max <= min || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();

    const available = marks.filter((mark) => !disabledMarks.includes(mark));
    if (!available.length) return;
    const index = available.reduce(
      (best, mark, i) => (Math.abs(mark - value) < Math.abs(available[best] - value) ? i : best),
      0,
    );
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? available.length - 1
          : Math.max(0, Math.min(available.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)));
    choosePosition(((available[nextIndex] - min) / (max - min)) * 100);
  }

  const displayedValue = Math.round(min + ((max - min) * position) / 100);
  return (
    <div
      className={`snap-slider ${isDragging ? "dragging" : ""} ${max <= min ? "fixed" : ""}`}
      role="slider"
      aria-disabled={max <= min}
      aria-label={label}
      aria-valuemin={marks.find((mark) => !disabledMarks.includes(mark)) ?? min}
      aria-valuemax={max}
      aria-valuenow={displayedValue}
      tabIndex={max <= min ? -1 : 0}
      onPointerDown={startDrag}
      onPointerMove={(event) => {
        if (dragging.current) {
          choosePosition(readPosition(event) - grabOffset.current);
        }
      }}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
    >
      <div className="snap-slider-rail" ref={railRef}>
        <span className="snap-slider-fill" style={{ width: `${thumbPosition(position)}px` }} />
        {marks.map((mark) => (
          <span
            key={mark}
            className={
              "snap-slider-stop " +
              (disabledMarks.includes(mark) ? "blocked" : mark <= displayedValue ? "passed" : "")
            }
            style={{ left: `${thumbPosition(((mark - min) / span) * 100)}px` }}
          />
        ))}
        <span className="snap-slider-thumb" style={{ left: `${thumbPosition(position)}px` }} />
      </div>
    </div>
  );
}
