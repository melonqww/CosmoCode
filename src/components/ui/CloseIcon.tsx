export const CLOSE_ICON_PATH = "M6 6l12 12M18 6 6 18";

// DOM-based note blocks use exactly the same geometry as React buttons.
export function closeIconMarkup(size = 15) {
  return '<svg class="ui-close-icon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + CLOSE_ICON_PATH + '" /></svg>';
}

export function CloseIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      className="ui-close-icon"
      style={{ width: size, height: size }}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={CLOSE_ICON_PATH} />
    </svg>
  );
}
