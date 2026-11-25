/**
 * Detects auto-generated container hostnames (e.g. Docker 12-char or 64-char hex IDs like
 * `94f4171bf12b`) and generic internal fallback labels so Silan displays a human-friendly name
 * ("This machine" / "这台机器") instead of a raw container hash when the user hasn't named the host.
 */
const OPAQUE_CONTAINER_HEX_RE = /^[0-9a-f]{12,64}$/i;

export function isOpaqueMachineHostname(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length === 0) return true;
  if (trimmed === "T3 environment") return true;
  if (OPAQUE_CONTAINER_HEX_RE.test(trimmed)) return true;
  return false;
}

export function resolveSilanMachineDisplayLabel(
  rawLabel: string | null | undefined,
  fallback: string,
): string {
  if (!rawLabel) return fallback;
  const trimmed = rawLabel.trim();
  if (isOpaqueMachineHostname(trimmed)) return fallback;
  return trimmed;
}
