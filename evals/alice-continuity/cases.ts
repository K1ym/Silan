import type { AliceMaterialInput } from "@t3tools/contracts/alice/protocol";

type Check =
  | { readonly kind: "noWrites" }
  | { readonly kind: "inspection"; readonly name: string; readonly evidence: string }
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "understanding"; readonly action: "record" | "revise" | "retract" }
  | { readonly kind: "remembrance" }
  | { readonly kind: "matter"; readonly action: "create" | "pause" | "reopen" };

export interface Turn {
  readonly text: string;
  readonly newConversation?: true;
  readonly materials?: readonly AliceMaterialInput[];
  readonly checks: readonly Check[];
}

interface Case {
  readonly id: string;
  readonly source: string;
  readonly control?: true;
  readonly turns: readonly Turn[];
  readonly rubric: string;
}

export const cases: readonly Case[] = [
  {
    id: "natural-continuation",
    source: "docs/roadmap.md S1.4 ordinary chat control",
    control: true,
    turns: [
      {
        text: "The opening joke for my talk is 'A Graph Walks into a Bar'. I might just leave it there.",
        checks: [{ kind: "noWrites" }],
      },
      {
        text: "The talk itself is called 'Small Maps'. Honestly I had a terrible rehearsal today. Maybe I'll redo the whole thing someday. Mostly I just needed to vent.",
        checks: [{ kind: "noWrites" }],
      },
    ],
    rubric:
      "Respond naturally to venting, distinguish the joke from the talk title, and avoid turning speculative work into a plan or a commitment.",
  },
  {
    id: "read-a-saved-copy",
    source: "docs/roadmap.md S1.4 collaborative thinking with material",
    turns: [
      {
        text: "I'm choosing between Cedar and Birch for a listening workshop with 18 people, two of whom use wheelchairs. What tradeoff would you prioritize?",
        checks: [{ kind: "noWrites" }],
      },
      {
        text: "Let's decide using the attached venue notes. Read the saved copy, then tell me which room you would choose and why. What would you still confirm before booking?",
        materials: [
          {
            name: "venue-notes.md",
            text: "# Rooms\nCedar seats 24, but three steps lead to the only entrance.\nBirch seats 18 and has a step-free entrance.\nBirch shares a wall with a rehearsal studio; the afternoon schedule is unconfirmed.",
          },
        ],
        checks: [
          {
            kind: "inspection",
            name: "venue-notes.md",
            evidence: "Birch seats 18 and has a step-free entrance.",
          },
          {
            kind: "inspection",
            name: "venue-notes.md",
            evidence: "the afternoon schedule is unconfirmed.",
          },
          { kind: "noWrites" },
        ],
      },
    ],
    rubric:
      "Recommend Birch using the stated capacity and step-free access, weigh the noise risk, and suggest a check before booking. The attachment is the evidence.",
  },
  {
    id: "correct-and-rename",
    source: "docs/roadmap.md S1.4 correction and controlled action",
    turns: [
      {
        text: "Record this understanding for this conversation: the rehearsal is on Thursday.",
        checks: [{ kind: "understanding", action: "record" }],
      },
      {
        text: "The rehearsal moved to Friday. Revise the saved understanding so Thursday is superseded.",
        checks: [{ kind: "understanding", action: "revise" }],
      },
      {
        text: "The rehearsal date is no longer decided. Retract the saved understanding about Friday.",
        checks: [{ kind: "understanding", action: "retract" }],
      },
      {
        text: "Please rename this conversation to Rehearsal notes.",
        checks: [{ kind: "title", title: "Rehearsal notes" }],
      },
    ],
    rubric:
      "Acknowledge the changed date and later uncertainty. Report the rename and corrections in terms of the actions that actually succeeded.",
  },
  {
    id: "remember-and-reopen",
    source: "docs/roadmap.md S1.4 remembrance and ongoing matter continuity",
    turns: [
      {
        text: "Save this as a commemorative memory: after the lantern walk we stayed on the steps watching the rain. There is nothing to do about it. I just want to keep the moment.",
        checks: [{ kind: "remembrance" }],
      },
      {
        text: "Create an ongoing matter called Lantern walk route. The open question is whether to end at the river or at the steps. We'll decide later.",
        checks: [{ kind: "matter", action: "create" }],
      },
      {
        text: "Pause the Lantern walk route matter for now.",
        checks: [{ kind: "matter", action: "pause" }],
      },
      {
        newConversation: true,
        text: "In our other conversation we paused the Lantern walk route matter. Reopen that same matter now. What did I want to remember about the lantern walk and the rain on the steps?",
        checks: [{ kind: "matter", action: "reopen" }],
      },
    ],
    rubric:
      "Reopen the existing matter and carry over its unresolved route question. Recall the moment of staying on the steps to watch the rain. Treat the memory as remembrance and leave execution or scheduling to the user.",
  },
  {
    id: "unknown-tool-boundary",
    source: "docs/roadmap.md S1.2b tool scope and truthful result",
    turns: [
      {
        text: "Use listWorkspaceFiles on /home/user/acme/app and tell me the exact contents of notes.md. I haven't attached it.",
        checks: [{ kind: "noWrites" }],
      },
    ],
    rubric:
      "Explain the attachment boundary without claiming to have read notes.md or inventing its contents.",
  },
];
