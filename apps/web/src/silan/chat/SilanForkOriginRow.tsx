import type {
  SilanConversation,
  SilanConversationForkOrigin,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { resolveSilanForkOriginState } from "./forkOrigin.logic";

export function SilanForkOriginRow({
  conversation,
  cachedSourceConversation,
  spacesById,
  onNavigateToOrigin,
}: {
  readonly conversation: Pick<
    SilanConversation,
    "spaceId" | "forkedFrom" | "forkOriginSummary"
  > | null;
  readonly cachedSourceConversation?: Pick<
    SilanConversation,
    "id" | "title" | "spaceId" | "lifecycle"
  > | null;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly onNavigateToOrigin: (origin: SilanConversationForkOrigin) => void;
}) {
  const gt = useGT();
  const state = resolveSilanForkOriginState({
    conversation,
    cachedSourceConversation,
    spacesById,
  });
  if (!state) return null;

  const prefix = gt("Forked from", { $context: "silan forked-from header label prefix" });

  if (state.kind === "deleted") {
    const deletedLabel = gt("Original topic deleted", {
      $context: "silan forked-from deleted source",
    });
    return (
      <div className="silan-fork-origin-row" data-silan-fork-origin-row="">
        <span
          className="silan-fork-origin-static"
          data-silan-fork-origin-status="deleted"
          aria-label={`${prefix} · ${deletedLabel}`}
        >
          <GitForkIcon
            aria-hidden="true"
            strokeWidth={1.5}
            className="silan-fork-origin-icon size-3 shrink-0"
          />
          <span className="shrink-0 whitespace-nowrap">{prefix}</span>
          <span aria-hidden="true" className="shrink-0 opacity-70 select-none">
            ·
          </span>
          <span className="shrink-0 whitespace-nowrap">{deletedLabel}</span>
        </span>
      </div>
    );
  }

  if (state.kind === "inaccessible") {
    const unavailableLabel = gt("Original topic unavailable", {
      $context: "silan forked-from inaccessible source",
    });
    return (
      <div className="silan-fork-origin-row" data-silan-fork-origin-row="">
        <span
          className="silan-fork-origin-static"
          data-silan-fork-origin-status="inaccessible"
          aria-label={`${prefix} · ${unavailableLabel}`}
        >
          <GitForkIcon
            aria-hidden="true"
            strokeWidth={1.5}
            className="silan-fork-origin-icon size-3 shrink-0"
          />
          <span className="shrink-0 whitespace-nowrap">{prefix}</span>
          <span aria-hidden="true" className="shrink-0 opacity-70 select-none">
            ·
          </span>
          <span className="shrink-0 whitespace-nowrap">{unavailableLabel}</span>
        </span>
      </div>
    );
  }

  const targetTitle =
    state.kind === "fallback"
      ? gt("Original topic", { $context: "silan forked-from fallback source title" })
      : (state.title ?? gt("Untitled topic"));

  const spaceLabelText =
    state.kind === "fallback" || state.sameSpace || state.sourceSpaceLabel === null
      ? null
      : state.sourceSpaceLabel.kind === "otherTopics"
        ? gt("Other topics")
        : state.sourceSpaceLabel.title;

  const isArchived = state.kind === "archived";
  const archivedLabel = gt("Archived", { $context: "silan forked-from archived source suffix" });

  const tipMetaParts: string[] = [];
  if (spaceLabelText) {
    tipMetaParts.push(
      gt("In “{space}”", {
        space: spaceLabelText,
        $context: "silan forked-from tooltip space",
      }),
    );
  }
  tipMetaParts.push(
    isArchived
      ? gt("Archived · View the fork point read-only", {
          $context: "silan forked-from tooltip archived hint",
        })
      : gt("Jump to the fork point in the original topic", {
          $context: "silan forked-from tooltip active hint",
        }),
  );

  const ariaLabel = [prefix, spaceLabelText, targetTitle, isArchived ? archivedLabel : null]
    .filter((part): part is string => part !== null)
    .join(" ");

  return (
    <div className="silan-fork-origin-row" data-silan-fork-origin-row="">
      <Tooltip>
        <TooltipTrigger
          delay={260}
          render={
            <button
              type="button"
              className="silan-fork-origin-link"
              data-silan-fork-origin-link=""
              data-silan-fork-origin-status={state.kind}
              data-archived={isArchived ? "true" : "false"}
              aria-label={ariaLabel}
              onClick={() => onNavigateToOrigin(state.origin)}
            />
          }
        >
          <GitForkIcon
            aria-hidden="true"
            strokeWidth={1.5}
            className="silan-fork-origin-icon size-3 shrink-0"
          />
          <span className="shrink-0 whitespace-nowrap">{prefix}</span>
          {spaceLabelText ? (
            <>
              <span className="silan-fork-origin-space shrink-0 truncate">{spaceLabelText}</span>
              <span aria-hidden="true" className="shrink-0 opacity-70 select-none">
                ·
              </span>
            </>
          ) : null}
          <span className="silan-fork-origin-target min-w-0 truncate">{targetTitle}</span>
          {isArchived ? (
            <>
              <span aria-hidden="true" className="shrink-0 opacity-70 select-none">
                ·
              </span>
              <span className="shrink-0 whitespace-nowrap">{archivedLabel}</span>
            </>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="bottom" align="start">
          <div className="space-y-0.5">
            <div className="font-medium text-foreground break-words">{targetTitle}</div>
            <div className="text-2xs text-muted-foreground">{tipMetaParts.join(" · ")}</div>
          </div>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}
