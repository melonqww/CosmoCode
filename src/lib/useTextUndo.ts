import { useCallback, useEffect, useRef } from "react";

type TextSnapshot = {
  value: string;
  start: number;
  end: number;
  at: number;
};

const MAX_UNDO_STEPS = 120;
const COALESCE_MS = 450;

export function useTextUndo(
  scopeKey: string,
  value: string,
  setValue: (next: string) => void,
  inputRef: React.RefObject<HTMLTextAreaElement | null>,
) {
  const undoStack = useRef<TextSnapshot[]>([]);
  const redoStack = useRef<TextSnapshot[]>([]);
  const lastValue = useRef(value);
  const lastAt = useRef(0);
  const applying = useRef(false);

  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
    lastValue.current = value;
    lastAt.current = 0;
  }, [scopeKey]);

  // Track external/controlled changes (typing, paste, voice, skill insertion).
  useEffect(() => {
    if (applying.current) {
      applying.current = false;
      lastValue.current = value;
      return;
    }
    if (value === lastValue.current) return;

    const now = Date.now();
    const prev = lastValue.current;
    const input = inputRef.current;
    const start = input?.selectionStart ?? prev.length;
    const end = input?.selectionEnd ?? prev.length;
    const diffLen = Math.abs(value.length - prev.length);
    const isBoundary =
      diffLen > 1 ||
      now - lastAt.current > COALESCE_MS ||
      undoStack.current.length === 0 ||
      /[\s\n]$/.test(value) !== /[\s\n]$/.test(prev);

    if (isBoundary) {
      undoStack.current.push({ value: prev, start, end, at: now });
      if (undoStack.current.length > MAX_UNDO_STEPS) {
        undoStack.current.shift();
      }
    }
    redoStack.current = [];
    lastValue.current = value;
    lastAt.current = now;
  }, [value, inputRef]);

  const applySnapshot = useCallback(
    (snap: TextSnapshot) => {
      applying.current = true;
      setValue(snap.value);
      window.requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        const posStart = Math.min(snap.start, snap.value.length);
        const posEnd = Math.min(snap.end, snap.value.length);
        input.setSelectionRange(posStart, posEnd);
      });
    },
    [setValue, inputRef],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (event.altKey || (!event.ctrlKey && !event.metaKey)) return false;
      const isZ = event.code === "KeyZ" || event.key.toLowerCase() === "z";
      const isY = event.code === "KeyY" || event.key.toLowerCase() === "y";

      if (isZ && !event.shiftKey) {
        const previous = undoStack.current.pop();
        if (!previous) return false;
        event.preventDefault();
        const input = event.currentTarget;
        redoStack.current.push({
          value,
          start: input.selectionStart,
          end: input.selectionEnd,
          at: Date.now(),
        });
        applySnapshot(previous);
        return true;
      }

      if ((isZ && event.shiftKey) || (isY && !event.shiftKey)) {
        const next = redoStack.current.pop();
        if (!next) return false;
        event.preventDefault();
        const input = event.currentTarget;
        undoStack.current.push({
          value,
          start: input.selectionStart,
          end: input.selectionEnd,
          at: Date.now(),
        });
        applySnapshot(next);
        return true;
      }

      return false;
    },
    [value, applySnapshot],
  );

  return { onKeyDown };
}
