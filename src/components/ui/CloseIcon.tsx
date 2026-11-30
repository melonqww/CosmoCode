export function CloseIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      className="ui-close-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}
