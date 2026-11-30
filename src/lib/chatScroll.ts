/** Follow actual content growth (lazy math, visuals, fonts), not just React renders. */
export function followChatBottom(panel: HTMLElement, content: HTMLElement, follow: { current: boolean }) {
  let frame: number | undefined,
    disposed = false,
    dragging = false,
    towardBottom = false,
    touchY: number | undefined;
  const nearBottom = () => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 90;
  const schedule = () => {
    if (disposed || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!disposed && follow.current) panel.scrollTop = panel.scrollHeight;
    });
  };
  const scroll = () => {
    if (dragging) follow.current = nearBottom();
    else if (!follow.current && towardBottom && nearBottom()) follow.current = true;
  };
  const wheel = (event: WheelEvent) => {
    if (event.deltaY < 0) {
      follow.current = false;
      towardBottom = false;
    } else if (event.deltaY > 0) towardBottom = true;
  };
  const touchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY;
  };
  const touchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY;
    if (y !== undefined && touchY !== undefined) {
      if (y > touchY) {
        follow.current = false;
        towardBottom = false;
      } else if (y < touchY) towardBottom = true;
    }
    touchY = y;
  };
  const pointerDown = (event: PointerEvent) => {
    const rect = panel.getBoundingClientRect();
    if (event.clientX >= rect.left + panel.clientLeft + panel.clientWidth) dragging = true;
  };
  const pointerUp = () => {
    dragging = false;
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]'))
      return;
    if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) {
      follow.current = false;
      towardBottom = false;
    }
    if (["ArrowDown", "PageDown"].includes(event.key) || (event.key === " " && !event.shiftKey))
      towardBottom = true;
    if (event.key === "End") {
      follow.current = true;
      schedule();
    }
  };
  panel.addEventListener("scroll", scroll, { passive: true });
  panel.addEventListener("wheel", wheel, { passive: true });
  panel.addEventListener("touchstart", touchStart, { passive: true });
  panel.addEventListener("touchmove", touchMove, { passive: true });
  panel.addEventListener("pointerdown", pointerDown);
  panel.addEventListener("keydown", keyDown);
  document.addEventListener("pointerup", pointerUp);
  const observer = new ResizeObserver(schedule);
  observer.observe(content);
  observer.observe(panel);
  const composer = panel.querySelector(".composer-area");
  if (composer) observer.observe(composer);
  document.fonts?.addEventListener("loadingdone", schedule);
  void document.fonts?.ready.then(schedule);
  schedule();
  return () => {
    disposed = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    observer.disconnect();
    panel.removeEventListener("scroll", scroll);
    panel.removeEventListener("wheel", wheel);
    panel.removeEventListener("touchstart", touchStart);
    panel.removeEventListener("touchmove", touchMove);
    panel.removeEventListener("pointerdown", pointerDown);
    panel.removeEventListener("keydown", keyDown);
    document.removeEventListener("pointerup", pointerUp);
    document.fonts?.removeEventListener("loadingdone", schedule);
  };
}
