export function DisclosureIcon({
  className = "",
  direction = "down",
}: {
  className?: string;
  direction?: "down" | "right";
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={direction === "right" ? "m6 3.5 4.5 4.5-4.5 4.5" : "m3.5 6 4.5 4.5L12.5 6"} />
    </svg>
  );
}
export function TerminalIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="m6 7 3 3-3 3m5 0h3" />
    </svg>
  );
}
export function CopyResultIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="7" y="7" width="9" height="10" rx="1.8" />
      <path d="M13 5V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v8A1.5 1.5 0 0 0 4.5 14H5" />
    </svg>
  );
}

export function PinActionIcon() {
  return (
    <svg className="note-pin-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="none"
        d="m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91Z"
      />
    </svg>
  );
}
export function PinnedStarIcon() {
  return (
    <svg className="pinned-star-icon" viewBox="0 0 24 24" aria-hidden="true" style={{ color: "#e5bf62" }}>
      <path
        fill="currentColor"
        stroke="none"
        d="m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91Z"
      />
    </svg>
  );
}
