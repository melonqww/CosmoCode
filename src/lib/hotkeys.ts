export type HotkeyAction = "prevTurn" | "nextTurn" | "searchChat" | "newChat";

export type HotkeyBinding = {
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  code: string;
};

export type HotkeyMap = Partial<Record<HotkeyAction, HotkeyBinding>>;

export const DEFAULT_HOTKEYS: Record<HotkeyAction, HotkeyBinding> = {
  prevTurn: { alt: true, code: "ArrowUp" },
  nextTurn: { alt: true, code: "ArrowDown" },
  searchChat: { ctrl: true, code: "KeyF" },
  newChat: { ctrl: true, code: "KeyN" },
};

export const HOTKEY_META: { action: HotkeyAction; label: string; description: string }[] = [
  {
    action: "prevTurn",
    label: "Предыдущее сообщение",
    description: "Плавный переход к предыдущему вашему сообщению в чате.",
  },
  {
    action: "nextTurn",
    label: "Следующее сообщение",
    description: "Плавный переход к следующему вашему сообщению в чате.",
  },
  {
    action: "searchChat",
    label: "Поиск по чату",
    description: "Открывает строку поиска и перехода по совпадениям в текущем диалоге.",
  },
  {
    action: "newChat",
    label: "Новый чат",
    description: "Создаёт новый пустой чат.",
  },
];

export function resolveHotkeys(overrides?: HotkeyMap): Record<HotkeyAction, HotkeyBinding> {
  return {
    prevTurn: overrides?.prevTurn ?? DEFAULT_HOTKEYS.prevTurn,
    nextTurn: overrides?.nextTurn ?? DEFAULT_HOTKEYS.nextTurn,
    searchChat: overrides?.searchChat ?? DEFAULT_HOTKEYS.searchChat,
    newChat: overrides?.newChat ?? DEFAULT_HOTKEYS.newChat,
  };
}

export function matchesHotkey(event: KeyboardEvent, binding: HotkeyBinding): boolean {
  const ctrlOrMeta = event.ctrlKey || event.metaKey;
  if (Boolean(binding.ctrl) !== ctrlOrMeta) return false;
  if (Boolean(binding.alt) !== event.altKey) return false;
  if (Boolean(binding.shift) !== event.shiftKey) return false;
  return event.code === binding.code;
}

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

export function bindingFromEvent(event: KeyboardEvent): HotkeyBinding | null {
  if (MODIFIER_CODES.has(event.code)) return null;
  const ctrl = event.ctrlKey || event.metaKey;
  const alt = event.altKey;
  const shift = event.shiftKey;
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(event.code);
  if (!ctrl && !alt && !isFunctionKey) return null;
  return {
    ...(ctrl ? { ctrl: true } : {}),
    ...(alt ? { alt: true } : {}),
    ...(shift ? { shift: true } : {}),
    code: event.code,
  };
}

const CODE_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "Space",
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Del",
  Tab: "Tab",
  Slash: "/",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
};

export function formatKeyCode(code: string): string {
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (code.startsWith("Key") && code.length === 4) return code.slice(3);
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  return code;
}

export function formatHotkey(binding: HotkeyBinding): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push("Ctrl");
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  parts.push(formatKeyCode(binding.code));
  return parts.join(" + ");
}

export function formatTurnNavigationHint(prev: HotkeyBinding, next: HotkeyBinding): string {
  if (
    Boolean(prev.ctrl) === Boolean(next.ctrl) &&
    Boolean(prev.alt) === Boolean(next.alt) &&
    Boolean(prev.shift) === Boolean(next.shift)
  ) {
    const mods: string[] = [];
    if (prev.ctrl) mods.push("Ctrl");
    if (prev.alt) mods.push("Alt");
    if (prev.shift) mods.push("Shift");
    const prefix = mods.length ? `${mods.join(" + ")} + ` : "";
    return `${prefix}${formatKeyCode(prev.code)} / ${formatKeyCode(next.code)}`;
  }
  return `${formatHotkey(prev)} · ${formatHotkey(next)}`;
}
