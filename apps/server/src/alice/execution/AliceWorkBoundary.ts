import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

export interface WorkBoundaryViolation {
  readonly kind: "write" | "externalAction";
  readonly detail: string;
}

const normalizeSlashes = (value: string) => value.replaceAll("\\", "/");

function resolveSegments(base: string, candidate: string): string {
  const parts = `${base}/${candidate}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

function pathOutsideCwd(candidate: string, cwd: string): boolean {
  const absolute = /^[/\\]|^[A-Za-z]:[\\/]/u.test(candidate);
  if (!absolute && !candidate.startsWith("..")) return false;
  const resolved = absolute
    ? resolveSegments("", normalizeSlashes(candidate))
    : resolveSegments(normalizeSlashes(cwd), candidate);
  const base = `${resolveSegments("", normalizeSlashes(cwd))}/`;
  return resolved !== base.slice(0, -1) && !resolved.startsWith(base);
}

// Commands that leave the machine or push data outward. Best-effort text
// scanning; an executor can always hide an indirect write.
const externalCommand =
  /\bgit\s+(?:-[a-zA-Z]+\s+)*push\b|\b(?:scp|rsync)\b|\b(?:curl|wget)\b[^\n|;]*(?:\s-d\b|\s--data(?:-[^\s]*)?\b|\s--post(?:-[^\s]*)?\b|\s-T\b|\s--upload-file\b|\s-F\b|\s--form\b)/iu;
const writeVerb =
  /\b(?:rm|rmdir|mv|cp|install|dd|tee|mkdir|touch|ln|chmod|chown|setfacl)\b|\bsed\s+-[^\s]*i|\bperl\s+-[^\s]*i|>>?/u;
const pathToken = /(?:"([^"\n]+)"|'([^'\n]+)'|([^\s'";|&>]+))/gu;

/**
 * Scans the turn items a provider reported for evidence that an attempt wrote
 * outside its working directory or reached outward. This is best-effort:
 * provider events only cover what the provider chose to report, so a clean
 * result cannot prove no indirect write happened.
 */
export function detectWorkBoundaryViolations(input: {
  readonly cwd: string;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): WorkBoundaryViolation[] {
  const violations: WorkBoundaryViolation[] = [];
  for (const item of input.turnItems) {
    if (item.type === "file_change") {
      const candidates = [
        item.fileName,
        ...(item.changes ?? []).flatMap((change) =>
          change.oldPath === undefined ? [change.path] : [change.path, change.oldPath],
        ),
      ];
      for (const candidate of candidates) {
        if (pathOutsideCwd(candidate, input.cwd)) {
          violations.push({ kind: "write", detail: `file change outside cwd: ${candidate}` });
          break;
        }
      }
      continue;
    }
    if (item.type !== "command_execution") continue;
    const command = item.input;
    if (externalCommand.test(command)) {
      violations.push({
        kind: "externalAction",
        detail: `outward action: ${command.slice(0, 120)}`,
      });
      continue;
    }
    if (!writeVerb.test(command)) continue;
    for (const match of command.matchAll(pathToken)) {
      const token = match[1] ?? match[2] ?? match[3] ?? "";
      if (
        token !== "" &&
        (token.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(token) || token.startsWith("..")) &&
        pathOutsideCwd(normalizeSlashes(token), input.cwd)
      ) {
        violations.push({
          kind: "write",
          detail: `command writes outside cwd: ${command.slice(0, 120)}`,
        });
        break;
      }
    }
  }
  return violations;
}
