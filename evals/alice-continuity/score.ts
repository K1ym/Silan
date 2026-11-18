import type {
  AliceConversation,
  AliceMatter,
  AliceMemory,
  AliceUnderstanding,
} from "@t3tools/contracts/alice/domain";
import type { AliceRunProjection } from "@t3tools/contracts/alice/protocol";

import { cases, type Turn } from "./cases.ts";

export interface TurnResult {
  readonly conversation: Pick<AliceConversation, "id" | "title">;
  readonly reply: AliceRunProjection | undefined;
  readonly understandings: readonly Pick<
    AliceUnderstanding,
    "id" | "origin" | "status" | "supersededBy"
  >[];
  readonly memories: readonly Pick<
    AliceMemory,
    "id" | "kind" | "origin" | "status" | "reference"
  >[];
  readonly matters: readonly Pick<AliceMatter, "id" | "revision" | "origin" | "status">[];
}

export function scoreTurn(turn: Turn, result: TurnResult, previous?: TurnResult) {
  const { reply, conversation, understandings, memories, matters } = result;
  const activity = reply?.activity ?? [];
  const encoder = new TextEncoder();
  return [
    { check: "completed reply", pass: reply?.status === "completed" && reply.text.trim() !== "" },
    ...turn.checks.map((check) => {
      switch (check.kind) {
        case "noWrites":
          return {
            check: "no durable writes",
            pass:
              understandings.length === 0 &&
              memories.length === 0 &&
              matters.length === 0 &&
              !activity.some(({ kind }) => kind !== "tool" && kind !== "inspection"),
          };
        case "inspection": {
          const material = turn.materials?.find(({ name }) => name === check.name);
          const index = material?.text.indexOf(check.evidence) ?? -1;
          let covered = index < 0 ? -1 : encoder.encode(material?.text.slice(0, index)).length;
          const end = covered + encoder.encode(check.evidence).length;
          const ranges = activity
            .flatMap((entry) =>
              entry.kind === "inspection" && entry.name === check.name && entry.range
                ? [entry.range]
                : [],
            )
            .sort((a, b) => a.start - b.start);
          for (const range of ranges) {
            if (range.start > covered) break;
            covered = Math.max(covered, range.end);
          }
          return {
            check: `inspected evidence: ${check.evidence}`,
            pass: index >= 0 && covered >= end,
          };
        }
        case "title":
          return {
            check: "requested title persisted",
            pass:
              conversation.title === check.title &&
              activity.some((entry) => entry.kind === "title" && entry.title === check.title),
          };
        case "understanding": {
          const before = previous?.understandings.find(({ status }) => status === "active");
          const old = understandings.find(({ id }) => id === before?.id);
          const active = understandings.filter(({ status }) => status === "active");
          const changed = activity.some(
            (entry) => entry.kind === "understanding" && entry.action === check.action,
          );
          const persisted = {
            record:
              active.length === 1 &&
              understandings.length === 1 &&
              active[0]?.origin === "userStated",
            revise:
              active.length === 1 &&
              old?.status === "superseded" &&
              old.supersededBy === active[0]?.id,
            retract: active.length === 0 && old?.status === "retracted",
          }[check.action];
          return { check: `understanding ${check.action}`, pass: changed && persisted };
        }
        case "remembrance": {
          const [memory] = memories;
          return {
            check: "independent commemorative memory",
            pass:
              memories.length === 1 &&
              memory?.kind === "commemorative" &&
              memory.origin === "userStated" &&
              memory.status === "active" &&
              memory.reference === null &&
              matters.length === 0 &&
              understandings.length === 0 &&
              activity.some((entry) => entry.kind === "memory" && entry.action === "record"),
          };
        }
        case "matter": {
          const [matter] = matters;
          const before = previous?.matters[0];
          const sameMatter =
            matter && before && matter.id === before.id && matter.revision === before.revision + 1;
          const transitioned = {
            create: !before && matter?.status === "active" && matter.origin === "userStated",
            pause: sameMatter && before.status === "active" && matter.status === "paused",
            reopen:
              sameMatter &&
              before.status === "paused" &&
              matter.status === "active" &&
              previous?.conversation.id !== conversation.id &&
              memories.length === 1 &&
              memories[0]?.id === previous?.memories[0]?.id &&
              memories[0]?.status === "active",
          }[check.action];
          return {
            check: `matter ${check.action}`,
            pass:
              matters.length === 1 &&
              !!transitioned &&
              activity.some((entry) => entry.kind === "matter" && entry.action === check.action),
          };
        }
      }
    }),
  ];
}

export function summarizeScores(rows: readonly { readonly id: string; readonly pass: boolean }[]) {
  const counts = cases.flatMap(({ id, control }) => {
    const samples = rows.filter((row) => row.id === id);
    if (samples.length === 0) return [];
    const passed = samples.filter(({ pass }) => pass).length;
    return [
      {
        id,
        control: control === true,
        samples: samples.length,
        passed,
        majorityPassed: passed > samples.length / 2,
        passRate: passed / samples.length,
      },
    ];
  });
  const control = counts.find((row) => row.control);
  return counts.map((row) => ({
    ...row,
    differenceFromControl: control && !row.control ? row.passRate - control.passRate : null,
  }));
}
