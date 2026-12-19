import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type SilanUiIconId =
  | "memory"
  | "dynamic-note"
  | "canvas"
  | "approval"
  | "commitment"
  | "agent"
  | "space"
  | "privacy"
  | "forget"
  | "citation"
  | "deliberate"
  | "playbook"
  | "margin-note"
  | "devices"
  | "quick-summon"
  | "model-routing"
  | "secret-vault"
  | "federation";

function renderIconGeometry(id: SilanUiIconId): ReactNode {
  switch (id) {
    case "memory":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M19.8 16.0V5.6C16.2 5.6 13.6 8.3 13.6 11.6L16.5 16.0A3.8 3.8 0 0 1 19.8 16.0Z"
            fill="currentColor"
            stroke="none"
          />
          <path
            className="silan-ui-duotone"
            d="M16.0 19.8H4.6C4.6 14.0 8.5 10.6 12.8 11.4L16.8 16.6A3.8 3.8 0 0 0 16.0 19.8Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M19.8 16.0V5.8C16.0 5.6 13.3 8.4 13.3 11.8L16.9 16.8" />
          <path d="M16.0 19.8H4.6C4.6 14.2 8.2 10.6 12.8 11.5L16.9 16.8" />
          <path d="M16.0 19.8A3.8 3.8 0 0 1 19.8 16.0" />
        </>
      );
    case "dynamic-note":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M5.5 6.5A2.5 2.5 0 0 1 8 4H16A2.5 2.5 0 0 1 18.5 6.5V14.2L14.2 18.5H8A2.5 2.5 0 0 1 5.5 16Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M14.2 19.5H8A2.5 2.5 0 0 1 5.5 17V6.5A2.5 2.5 0 0 1 8 4H16A2.5 2.5 0 0 1 18.5 6.5V14.8" />
          <path d="M9 8.8H15M9 12.2H13.2" />
          <path d="M14.2 19.5V16.2A1.8 1.8 0 0 1 16 14.4H18.8L14.2 19.5Z" />
        </>
      );
    case "canvas":
      return (
        <>
          <rect className="silan-ui-duotone" x="9.5" y="9.5" width="7.5" height="7.5" rx="2" fill="currentColor" stroke="none" />
          <path d="M4 8V6A2 2 0 0 1 6 4H8M16 4H18A2 2 0 0 1 20 6V8M20 16V18A2 2 0 0 1 18 20H16M8 20H6A2 2 0 0 1 4 18V16" />
          <rect x="7" y="7" width="6.5" height="6.5" rx="1.6" />
          <rect x="10.5" y="10.5" width="6.5" height="6.5" rx="1.6" />
        </>
      );
    case "approval":
      return (
        <>
          <rect className="silan-ui-duotone" x="4.5" y="4.5" width="15" height="15" rx="4.5" fill="currentColor" stroke="none" />
          <rect x="4.5" y="4.5" width="15" height="15" rx="4.5" />
          <path d="M8.8 12.2L11.1 14.5L15.4 9.8" />
        </>
      );
    case "commitment":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M6.5 5.5A2 2 0 0 1 8.5 3.5H15.5A2 2 0 0 1 17.5 5.5V19.5L12 16.2L6.5 19.5Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M6.5 5.8A2.3 2.3 0 0 1 8.8 3.5H15.2A2.3 2.3 0 0 1 17.5 5.8V19.5L12 16.0L6.5 19.5V5.8Z" />
          <circle cx="12" cy="9.5" r="1.4" fill="currentColor" stroke="none" />
        </>
      );
    case "agent":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M6.2 11.2A5.8 5.8 0 0 1 17.8 11.2V16.8A2.7 2.7 0 0 1 15.1 19.5H8.9A2.7 2.7 0 0 1 6.2 16.8Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M6.2 11.2A5.8 5.8 0 0 1 17.8 11.2V16.8A2.7 2.7 0 0 1 15.1 19.5H8.9A2.7 2.7 0 0 1 6.2 16.8V11.2Z" />
          <path d="M10.2 11.4V12.8M13.8 11.4V12.8" strokeWidth="1.8" />
        </>
      );
    case "space":
      return (
        <>
          <rect className="silan-ui-duotone" x="4.5" y="7.5" width="12" height="12" rx="3" fill="currentColor" stroke="none" />
          <rect x="4.5" y="7.5" width="12" height="12" rx="3" />
          <path d="M8.5 7.5V6.5A2.5 2.5 0 0 1 11 4H17A2.5 2.5 0 0 1 19.5 6.5V12.5A2.5 2.5 0 0 1 17 15H16.5" />
        </>
      );
    case "privacy":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M12 4L18.8 6.8V11.6C18.8 15.8 15.9 18.8 12 20C8.1 18.8 5.2 15.8 5.2 11.6V6.8L12 4Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M12 4L18.8 6.8V11.6C18.8 15.8 15.9 18.8 12 20C8.1 18.8 5.2 15.8 5.2 11.6V6.8L12 4Z" />
          <circle cx="12" cy="11.5" r="2.4" />
        </>
      );
    case "forget":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M7 5.5H12.5V18.5H7A2.5 2.5 0 0 1 4.5 16V8A2.5 2.5 0 0 1 7 5.5Z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M12.5 5.5H7A2.5 2.5 0 0 0 4.5 8V16A2.5 2.5 0 0 0 7 18.5H12.5" />
          <path d="M12.5 5.5V18.5" />
          <circle cx="16.2" cy="8.2" r="0.95" fill="currentColor" stroke="none" />
          <circle cx="19.0" cy="12.0" r="0.95" fill="currentColor" stroke="none" />
          <circle cx="16.2" cy="15.8" r="0.95" fill="currentColor" stroke="none" />
          <circle cx="15.8" cy="12.0" r="0.7" fill="currentColor" stroke="none" />
        </>
      );
    case "citation":
      return (
        <>
          <circle className="silan-ui-duotone" cx="7.2" cy="16.8" r="3" fill="currentColor" stroke="none" />
          <circle cx="7.2" cy="16.8" r="2.7" />
          <path d="M9.6 15.2C12.2 13.4 13.8 10.6 14.5 6.8" />
          <path d="M11.6 7.8L14.6 5.5L17.2 8.2" />
          <path d="M14.5 16.8H19.2" />
        </>
      );
    case "deliberate":
      return (
        <>
          <path
            className="silan-ui-duotone"
            d="M12 7.2A5.8 5.8 0 0 1 12 16.8A5.8 5.8 0 0 1 12 7.2Z"
            fill="currentColor"
            stroke="none"
          />
          <circle cx="9.2" cy="12" r="5.8" />
          <circle cx="14.8" cy="12" r="5.8" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
        </>
      );
    case "playbook":
      return (
        <>
          <rect className="silan-ui-duotone" x="4.5" y="4.5" width="15" height="15" rx="3.5" fill="currentColor" stroke="none" />
          <rect x="4.5" y="4.5" width="15" height="15" rx="3.5" />
          <path d="M8.5 8.8H8.6M11.5 8.8H15.8M8.5 12H8.6M11.5 12H15.8M8.5 15.2H8.6M11.5 15.2H14.2" />
        </>
      );
    case "margin-note":
      return (
        <>
          <rect className="silan-ui-duotone" x="14.5" y="7" width="5.5" height="8" rx="1.6" fill="currentColor" stroke="none" />
          <path d="M4.5 6.5H11M4.5 11H11M4.5 15.5H9.2" />
          <rect x="14.5" y="7" width="5.5" height="8" rx="1.6" />
          <path d="M12.2 5V19" strokeOpacity="0.35" />
        </>
      );
    case "devices":
      return (
        <>
          <rect className="silan-ui-duotone" x="13.8" y="9.5" width="6.2" height="10" rx="1.6" fill="currentColor" stroke="none" />
          <path d="M11.2 16.5H6A2 2 0 0 1 4 14.5V6.8A2 2 0 0 1 6 4.8H15.5A2 2 0 0 1 17.5 6.8V7.4" />
          <path d="M7.5 19.5H11.2" />
          <rect x="13.8" y="9.5" width="6.2" height="10" rx="1.6" />
          <path d="M16.5 16.8H17.3" />
        </>
      );
    case "quick-summon":
      return (
        <>
          <rect className="silan-ui-duotone" x="4" y="6" width="16" height="12" rx="3.2" fill="currentColor" stroke="none" />
          <rect x="4" y="6" width="16" height="12" rx="3.2" />
          <path d="M8.5 10.5L10.8 12.2L8.5 13.9" />
          <path d="M13 13.9H15.8" />
        </>
      );
    case "model-routing":
      return (
        <>
          <circle className="silan-ui-duotone" cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="3.0" />
          <path d="M4.2 12H9M15 12H19.8" />
          <path d="M14.2 9.8L18.4 6.2M14.2 14.2L18.4 17.8" />
          <circle cx="19.2" cy="5.6" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="19.2" cy="18.4" r="1.1" fill="currentColor" stroke="none" />
        </>
      );
    case "secret-vault":
      return (
        <>
          <rect className="silan-ui-duotone" x="4.5" y="4.5" width="15" height="15" rx="4" fill="currentColor" stroke="none" />
          <rect x="4.5" y="4.5" width="15" height="15" rx="4" />
          <circle cx="12" cy="10.8" r="2.1" />
          <path d="M12 12.9V15.8" />
        </>
      );
    case "federation":
      return (
        <>
          <rect className="silan-ui-duotone" x="3.5" y="7.5" width="6.8" height="9" rx="2.2" fill="currentColor" stroke="none" />
          <rect className="silan-ui-duotone" x="13.7" y="7.5" width="6.8" height="9" rx="2.2" fill="currentColor" stroke="none" />
          <rect x="3.5" y="7.5" width="6.8" height="9" rx="2.2" />
          <rect x="13.7" y="7.5" width="6.8" height="9" rx="2.2" />
          <path d="M10.3 12H13.7" />
        </>
      );
  }
}

/**
 * Pure-React Silan 18-Icon Core Domain Suite (aligned with Phosphor 1.5px + Cobalt Duotone canon).
 * Strictly pure React SVG elements — zero innerHTML.
 */
export function SilanUiIcon({
  name,
  size = 18,
  active = false,
  variant = "regular",
  strokeWidth,
  className,
}: {
  name: SilanUiIconId;
  size?: number;
  active?: boolean;
  variant?: "regular" | "duotone";
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
      data-active={active ? "true" : undefined}
      data-variant={active ? "duotone" : variant}
      className={cn("silan-ui-icon", className)}
    >
      {renderIconGeometry(name)}
    </svg>
  );
}
