import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type PointerEvent as ReactPointerEvent,
} from "react";

type Item = { id: string; pinned?: boolean };
type Drag = {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  y: number;
  grabY: number;
  active: boolean;
  node: HTMLElement;
};

export function useProjectReorder<T extends Item>(items: T[], setItems: Dispatch<SetStateAction<T[]>>) {
  const listRef = useRef<HTMLElement>(null);
  const current = useRef({ items, setItems });
  current.current = { items, setItems };
  const drag = useRef<Drag | null>(null);
  const positions = useRef(new Map<string, number>());
  const animations = useRef(new Map<HTMLElement, Animation>());
  const suppressClick = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  function reduced() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  function nodes() {
    return Array.from(listRef.current?.querySelectorAll<HTMLElement>(":scope > [data-project-id]") ?? []);
  }
  function layoutTop(node: HTMLElement) {
    return (listRef.current?.getBoundingClientRect().top ?? 0) + node.offsetTop;
  }
  function follow() {
    const value = drag.current;
    if (value?.active)
      value.node.style.transform = "translateY(" + (value.y - value.grabY - layoutTop(value.node)) + "px)";
  }
  function remember() {
    positions.current = new Map(
      nodes().map((node) => [node.dataset.projectId!, node.getBoundingClientRect().top]),
    );
  }

  useLayoutEffect(() => {
    for (const node of nodes()) {
      if (node.dataset.projectId === drag.current?.id) continue;
      const before = positions.current.get(node.dataset.projectId!);
      animations.current.get(node)?.cancel();
      const after = node.getBoundingClientRect().top;
      if (before !== undefined && Math.abs(before - after) > 1 && !reduced()) {
        const animation = node.animate(
          [{ transform: "translateY(" + (before - after) + "px)" }, { transform: "translateY(0)" }],
          { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
        animations.current.set(node, animation);
        animation.onfinish = () => {
          if (animations.current.get(node) === animation) animations.current.delete(node);
        };
      }
    }
    positions.current.clear();
    follow();
  }, [items]);

  useEffect(() => {
    let frame = 0,
      lastTime = 0;
    function tick(time: number) {
      const value = drag.current;
      if (!value?.active) return;
      const scroll = listRef.current?.closest<HTMLElement>(".sidebar-lists");
      if (scroll) {
        const bounds = scroll.getBoundingClientRect(),
          edge = 42;
        const speed =
          value.y < bounds.top + edge
            ? -Math.min(1, (bounds.top + edge - value.y) / edge)
            : value.y > bounds.bottom - edge
              ? Math.min(1, (value.y - bounds.bottom + edge) / edge)
              : 0;
        scroll.scrollTop += (speed * 420 * Math.min(32, lastTime ? time - lastTime : 16)) / 1000;
      }
      lastTime = time;
      follow();
      const source = current.current.items.find((item) => item.id === value.id);
      if (source) {
        const group = nodes().filter((node) =>
          current.current.items.some(
            (item) => item.id === node.dataset.projectId && !!item.pinned === !!source.pinned,
          ),
        );
        const peers = group.filter((node) => node !== value.node);
        const index = peers.filter((node) => value.y > layoutTop(node) + 19).length;
        if (index !== group.indexOf(value.node)) {
          remember();
          const ordered = peers.map((node) => node.dataset.projectId!);
          ordered.splice(index, 0, value.id);
          const ranks = new Map(ordered.map((id, rank) => [id, rank]));
          current.current.setItems((previous) => {
            const movable = previous
              .filter((item) => ranks.has(item.id))
              .sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
            let next = 0;
            return previous.map((item) => (ranks.has(item.id) ? movable[next++] : item));
          });
        }
      }
      frame = requestAnimationFrame(tick);
    }
    function move(event: PointerEvent) {
      const value = drag.current;
      if (!value || event.pointerId !== value.pointerId) return;
      value.y = event.clientY;
      if (!value.active && Math.hypot(event.clientX - value.startX, event.clientY - value.startY) >= 6) {
        value.active = true;
        suppressClick.current = true;
        setDraggingId(value.id);
        value.node.classList.add("project-dragging");
        document.body.classList.add("project-reordering");
        frame = requestAnimationFrame(tick);
      }
      if (value.active) event.preventDefault();
    }
    function finish(event?: PointerEvent) {
      const value = drag.current;
      if (!value || (event && event.pointerId !== value.pointerId)) return;
      cancelAnimationFrame(frame);
      lastTime = 0;
      const transform = value.node.style.transform;
      value.node.style.transform = "";
      value.node.classList.remove("project-dragging");
      document.body.classList.remove("project-reordering");
      if (value.active && !reduced())
        value.node.animate([{ transform }, { transform: "translateY(0)" }], {
          duration: 180,
          easing: "cubic-bezier(.2,.8,.2,1)",
        });
      drag.current = null;
      setDraggingId(null);
    }
    function blur() {
      finish();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") finish();
    }
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", escape);
      cancelAnimationFrame(frame);
      drag.current?.node.classList.remove("project-dragging");
      if (drag.current) drag.current.node.style.transform = "";
      drag.current = null;
      document.body.classList.remove("project-reordering");
      for (const animation of animations.current.values()) animation.cancel();
      animations.current.clear();
    };
  }, []);

  function start(event: ReactPointerEvent<HTMLElement>, id: string, enabled: boolean) {
    suppressClick.current = false;
    if (!enabled || event.button !== 0 || !event.isPrimary) return;
    const node = event.currentTarget.closest<HTMLElement>("[data-project-id]");
    if (!node) return;
    drag.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      y: event.clientY,
      grabY: event.clientY - node.getBoundingClientRect().top,
      active: false,
      node,
    };
  }
  function consumeClick() {
    const value = suppressClick.current;
    suppressClick.current = false;
    return value;
  }
  function moveKeyboard(id: string, direction: number) {
    const item = current.current.items.find((item) => item.id === id);
    if (!item) return;
    const group = current.current.items.filter((entry) => !!entry.pinned === !!item.pinned);
    const index = group.findIndex((entry) => entry.id === id),
      target = group[index + direction];
    if (!target) return;
    remember();
    current.current.setItems((previous) => {
      const first = previous.findIndex((entry) => entry.id === id),
        second = previous.findIndex((entry) => entry.id === target.id);
      if (first < 0 || second < 0) return previous;
      const next = [...previous];
      [next[first], next[second]] = [next[second], next[first]];
      return next;
    });
  }
  return { listRef, draggingId, start, consumeClick, moveKeyboard };
}
