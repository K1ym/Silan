import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanMemoryId,
  SilanRevision,
  SilanUnderstandingId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, BookOpenIcon, FileTextIcon, GlobeIcon } from "lucide-react";

import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { getSilanSpaceMonogram } from "../../silan/spaces/silanSpacesQuery";
import { InlineButton } from "../ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";

export type SilanCitationSpaceScope =
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly title: string };

export type SilanCitationEntity =
  | {
      readonly kind: "memory";
      readonly key: string;
      readonly memoryId: SilanMemoryId;
      readonly revision: SilanRevision;
      readonly label: string;
      readonly origin: "userStated" | "silanInferred";
      readonly dateLabel: string;
      readonly quote: string;
      readonly fromTopicTitle?: string;
      readonly spaceScope?: SilanCitationSpaceScope | undefined;
      readonly canPause: boolean;
    }
  | {
      readonly kind: "understanding";
      readonly key: string;
      readonly understandingId: SilanUnderstandingId;
      readonly revision: SilanRevision;
      readonly label: string;
      readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
      readonly dateLabel: string;
      readonly quote: string;
      readonly fromTopicTitle?: string;
      readonly spaceScope?: SilanCitationSpaceScope | undefined;
      readonly canPause: boolean;
    }
  | {
      readonly kind: "note";
      readonly key: string;
      readonly objectId: SilanWorkObjectId;
      readonly label: string;
      readonly excerpt?: string | undefined;
      readonly noteReason?:
        | "pinnedBlocks"
        | "pinnedNote"
        | "createdNote"
        | "updatedNote"
        | "referencedNote"
        | undefined;
      readonly dateLabel?: string | undefined;
      readonly canClearFromTurn: boolean;
    }
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly botId: SilanBotId;
      readonly label: string;
      readonly summary?: string | undefined;
      readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
      readonly avatar: SilanCompanionAvatarInput;
    };

export function SilanEntityChip({
  entity,
  onOpenEntity,
  onSkipThisTime,
  onPauseEntity,
}: {
  readonly entity: SilanCitationEntity;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onSkipThisTime?: (entity: SilanCitationEntity) => void;
  readonly onPauseEntity?: (entity: SilanCitationEntity) => void;
}) {
  const gt = useGT();

  const displayLabel =
    entity.kind === "note" && !entity.label.trim() ? gt("Untitled note") : entity.label;

  const originShortLabel =
    entity.kind === "memory" || entity.kind === "understanding"
      ? entity.origin === "userStated"
        ? gt("You said")
        : gt("She noticed")
      : null;

  const spaceScope =
    entity.kind === "memory" || entity.kind === "understanding" ? entity.spaceScope : undefined;

  const headerTitle =
    entity.kind === "memory" || entity.kind === "understanding"
      ? spaceScope !== undefined
        ? `${spaceScope.kind === "global" ? gt("Global", { $context: "silan her space scope" }) : spaceScope.title} · ${originShortLabel}`
        : entity.origin === "userStated"
          ? gt("What you said on {date}", {
              date: entity.dateLabel,
              $context: "silan entity hover card header",
            })
          : gt("She noticed on {date}", {
              date: entity.dateLabel,
              $context: "silan entity hover card header",
            })
      : displayLabel;

  const openActionLabel =
    entity.kind === "memory" || entity.kind === "understanding"
      ? gt("Open in Remembers")
      : entity.kind === "note"
        ? gt("Open in Notes")
        : gt("Open Bot");

  const quoteText =
    entity.kind === "memory" || entity.kind === "understanding"
      ? entity.quote
      : entity.kind === "note"
        ? (entity.excerpt ??
          (entity.noteReason === "pinnedBlocks"
            ? gt("Referenced selected blocks from this note in this turn.")
            : entity.noteReason === "createdNote"
              ? gt("Silan created this note during this reply.")
              : entity.noteReason === "updatedNote"
                ? gt("Silan updated this note during this reply.")
                : entity.noteReason === "referencedNote"
                  ? gt("Referenced note “{title}”.", { title: displayLabel })
                  : gt("Referenced this note in this turn.")))
        : (entity.summary ??
          (entity.botReason === "delegatedBot"
            ? gt("Handed a task to this Bot in this turn.")
            : entity.botReason === "mentionedBot"
              ? gt("Mentioned in this turn.")
              : gt("Drafted companion for this conversation.")));

  const canSkip =
    onSkipThisTime !== undefined &&
    ((entity.kind === "memory" && entity.canPause) ||
      (entity.kind === "understanding" && entity.canPause) ||
      (entity.kind === "note" && entity.canClearFromTurn));

  const canPauseItem =
    onPauseEntity !== undefined &&
    ((entity.kind === "memory" && entity.canPause) ||
      (entity.kind === "understanding" && entity.canPause));

  return (
    <PreviewCard>
      <PreviewCardTrigger
        delay={120}
        closeDelay={100}
        render={<button type="button" data-silan-echip="" onClick={() => onOpenEntity(entity)} />}
      >
        {entity.kind === "bot" ? (
          <SilanCompanionAvatar avatar={entity.avatar} state="idle" diameterPx={16} />
        ) : (
          <span data-silan-echip-disc="" aria-hidden="true">
            {entity.kind === "note" ? (
              <FileTextIcon className="size-2.5" />
            ) : (
              <BookOpenIcon className="size-2.5" />
            )}
          </span>
        )}
        <span className="max-w-44 truncate">{displayLabel}</span>
      </PreviewCardTrigger>
      <PreviewCardPopup side="top" align="start" sideOffset={6} className="w-76 overflow-hidden">
        <div className="flex min-h-8 items-center gap-1.5 border-b border-border/70 bg-silan-mist/65 px-3 py-1 text-xs font-medium text-foreground">
          {entity.kind === "note" ? (
            <FileTextIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
          ) : entity.kind === "bot" ? (
            <SilanCompanionAvatar avatar={entity.avatar} state="idle" diameterPx={14} />
          ) : spaceScope?.kind === "space" ? (
            <span
              aria-hidden="true"
              className="inline-grid size-4 shrink-0 place-items-center rounded-sm bg-background text-2xs font-medium text-foreground ring-1 ring-inset ring-border"
            >
              {getSilanSpaceMonogram(spaceScope.title)}
            </span>
          ) : spaceScope?.kind === "global" ? (
            <GlobeIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <BookOpenIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
          )}
          <span className="min-w-0 truncate">{headerTitle}</span>
          <span className="ms-auto shrink-0 text-xs">
            <InlineButton tone="default" onClick={() => onOpenEntity(entity)}>
              <span>{openActionLabel}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </InlineButton>
          </span>
        </div>
        <div className="px-3 py-2.5 text-xs leading-4.5">
          <blockquote className="border-s-2 border-silan-ochre ps-2 text-foreground wrap-anywhere">
            {quoteText}
          </blockquote>
          {(entity.kind === "memory" && entity.fromTopicTitle) ||
          (entity.kind === "understanding" && entity.fromTopicTitle) ||
          (entity.kind === "note" && entity.dateLabel) ||
          spaceScope !== undefined ||
          canSkip ||
          canPauseItem ? (
            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">
                {(entity.kind === "memory" || entity.kind === "understanding") &&
                entity.fromTopicTitle
                  ? spaceScope !== undefined
                    ? `${gt("From “{topic}”", {
                        topic: entity.fromTopicTitle,
                        $context: "silan entity hover card source topic",
                      })} · ${entity.dateLabel}`
                    : gt("From “{topic}”", {
                        topic: entity.fromTopicTitle,
                        $context: "silan entity hover card source topic",
                      })
                  : entity.kind === "note" && entity.dateLabel
                    ? entity.dateLabel
                    : (entity.kind === "memory" || entity.kind === "understanding") &&
                        spaceScope !== undefined
                      ? entity.dateLabel
                      : null}
              </span>
              {canSkip || canPauseItem ? (
                <span className="inline-flex shrink-0 items-center gap-2.5 text-xs">
                  {canSkip ? (
                    <InlineButton tone="muted" onClick={() => onSkipThisTime(entity)}>
                      {gt("Don't use this time")}
                    </InlineButton>
                  ) : null}
                  {canPauseItem ? (
                    <InlineButton tone="default" onClick={() => onPauseEntity(entity)}>
                      {gt("Pause this")}
                    </InlineButton>
                  ) : null}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}
