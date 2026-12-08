// Small line icons drawn in the current text colour (emoji render inconsistently at small sizes).
import type { ReactNode } from "react";

/** A folded paper map: "show on the map". */
export function MapIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true">
      <path d="M3 7l6-3 6 3 6-3v13l-6 3-6-3-6 3z" />
      <path d="M9 4v13" />
      <path d="M15 7v13" />
    </svg>
  );
}

function LineIcon({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true">
      {children}
    </svg>
  );
}

/** A map pin: "add a place". */
export function PinIcon({ size = 16 }: { size?: number }) {
  return (
    <LineIcon size={size}>
      <path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z" />
      <circle cx="12" cy="10" r="2.2" />
    </LineIcon>
  );
}

/** A speech bubble: "add a note". */
export function NoteIcon({ size = 16 }: { size?: number }) {
  return (
    <LineIcon size={size}>
      <path d="M4 5h16v11H9l-4 4v-4H4z" />
      <path d="M8 9h8M8 12h5" />
    </LineIcon>
  );
}

/** Two sheets: "copy". */
export function CopyIcon({ size = 16 }: { size?: number }) {
  return (
    <LineIcon size={size}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </LineIcon>
  );
}
