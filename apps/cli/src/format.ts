function padRight(str: string, width: number): string {
  return str.length >= width ? str : `${str}${" ".repeat(width - str.length)}`;
}

const ANSI_ESCAPE_RX = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const CONTROL_CHARS_RX = /[\u0000-\u001f\u007f-\u009f]/g;

function sanitizeCell(val: unknown): string {
  if (val === null || val === undefined) return "-";
  const str = String(val)
    .replace(ANSI_ESCAPE_RX, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(CONTROL_CHARS_RX, "");
  return str.length > 96 ? `${str.slice(0, 93)}...` : str;
}

/**
 * Renders a compact human-readable ASCII table with aligned columns.
 */
export function formatTable(headers: readonly string[], rows: ReadonlyArray<readonly unknown[]>): string {
  if (rows.length === 0) {
    return "(none)\n";
  }
  const stringRows = rows.map((row) => headers.map((_, i) => sanitizeCell(row[i])));
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...stringRows.map((r) => r[i].length)),
  );
  const headerLine = headers.map((h, i) => padRight(h, widths[i])).join("  ").trimEnd();
  const sepLine = widths.map((w) => "-".repeat(w)).join("  ");
  const bodyLines = stringRows.map((r) => r.map((cell, i) => padRight(cell, widths[i])).join("  ").trimEnd());
  return `${[headerLine, sepLine, ...bodyLines].join("\n")}\n`;
}

/**
 * Renders a compact aligned key-value summary block.
 */
export function formatKeyValues(pairs: ReadonlyArray<readonly [string, unknown]>): string {
  const maxKey = Math.max(0, ...pairs.map(([k]) => k.length));
  const lines = pairs.map(([k, v]) => `${padRight(`${k}:`, maxKey + 1)}  ${sanitizeCell(v)}`);
  return `${lines.join("\n")}\n`;
}

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

export function formatJson(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}
