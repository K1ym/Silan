import type { SilanRunActivity } from "@t3tools/contracts/silan/protocol";

import type { SilanLiveToolInput } from "../thinking/silanTraceToolMap.logic";

interface InterleavedLiveReasoningInput {
  readonly round: number;
  readonly text: string;
  readonly textOffset?: number | undefined;
}

interface InterleavedLiveToolInput extends SilanLiveToolInput {
  readonly textOffset?: number | undefined;
}

interface SilanInterleavedTraceSegment {
  readonly kind: "trace";
  readonly key: string;
  readonly offset: number;
  readonly activity: ReadonlyArray<SilanRunActivity>;
  readonly liveReasoning?: InterleavedLiveReasoningInput | undefined;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput> | undefined;
  readonly isActiveTail: boolean;
  readonly hasVisibleTextAfter: boolean;
}

interface SilanInterleavedTextSegment {
  readonly kind: "text";
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly isLast: boolean;
}

type SilanInterleavedSegment = SilanInterleavedTraceSegment | SilanInterleavedTextSegment;

interface SilanInterleavedReplyPlan {
  readonly isInterleaved: boolean;
  readonly segments: ReadonlyArray<SilanInterleavedSegment>;
}

/**
 * Clamps a UTF-16 offset to `[0, text.length]` and advances past a lone high
 * surrogate so slicing never splits a surrogate pair.
 */
export function clampUtf16Boundary(text: string, rawOffset: number): number {
  const clamped = Math.max(0, Math.min(text.length, Math.trunc(rawOffset)));
  if (clamped > 0 && clamped < text.length) {
    const prev = text.charCodeAt(clamped - 1);
    const curr = text.charCodeAt(clamped);
    if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
      return clamped + 1;
    }
  }
  return clamped;
}

interface OffsetBucket {
  readonly offset: number;
  readonly activity: SilanRunActivity[];
  liveReasoning?: InterleavedLiveReasoningInput | undefined;
  readonly liveTools: SilanLiveToolInput[];
}

function isRunLevelMetadataActivity(entry: SilanRunActivity): boolean {
  return entry.kind === "title" || entry.kind === "recovery" || entry.kind === "budget";
}

export function buildInterleavedReplySegments(input: {
  readonly text: string;
  readonly activity?: ReadonlyArray<SilanRunActivity> | undefined;
  readonly liveReasoning?: InterleavedLiveReasoningInput | undefined;
  readonly liveTools?: ReadonlyArray<InterleavedLiveToolInput> | undefined;
}): SilanInterleavedReplyPlan {
  const { text, liveReasoning, liveTools } = input;
  const activity = input.activity ?? [];

  const bucketsByOffset = new Map<number, OffsetBucket>();
  const getBucket = (rawOffset: number): OffsetBucket => {
    const offset = clampUtf16Boundary(text, rawOffset);
    let bucket = bucketsByOffset.get(offset);
    if (!bucket) {
      bucket = { offset, activity: [], liveTools: [] };
      bucketsByOffset.set(offset, bucket);
    }
    return bucket;
  };

  let cursor = 0;
  for (const entry of activity) {
    let rawOffset: number;
    if (entry.textOffset !== undefined) {
      rawOffset = Math.max(cursor, entry.textOffset);
      if (!isRunLevelMetadataActivity(entry)) {
        cursor = rawOffset;
      }
    } else if (isRunLevelMetadataActivity(entry)) {
      rawOffset = 0;
    } else {
      rawOffset = cursor;
    }
    getBucket(rawOffset).activity.push(entry);
  }

  if (liveReasoning && liveReasoning.text.length > 0) {
    const rawOffset = Math.max(cursor, liveReasoning.textOffset ?? cursor);
    cursor = rawOffset;
    getBucket(rawOffset).liveReasoning = liveReasoning;
  }

  for (const tool of liveTools ?? []) {
    const rawOffset = Math.max(cursor, tool.textOffset ?? cursor);
    const { textOffset: _ignoredOffset, ...plainTool } = tool;
    getBucket(rawOffset).liveTools.push(plainTool);
  }

  const sortedBuckets = [...bucketsByOffset.values()].toSorted((a, b) => a.offset - b.offset);
  const isInterleaved = sortedBuckets.some((bucket) => bucket.offset > 0);

  if (!isInterleaved) {
    const single = sortedBuckets[0];
    const segments: SilanInterleavedSegment[] = [
      {
        kind: "trace",
        key: "trace-0",
        offset: 0,
        activity: single?.activity ?? [],
        ...(single?.liveReasoning ? { liveReasoning: single.liveReasoning } : {}),
        ...(single && single.liveTools.length > 0 ? { liveTools: single.liveTools } : {}),
        isActiveTail: true,
        hasVisibleTextAfter: text.length > 0,
      },
    ];
    if (text.length > 0) {
      segments.push({
        kind: "text",
        key: "text-0",
        start: 0,
        end: text.length,
        text,
        isLast: true,
      });
    }
    return { isInterleaved: false, segments };
  }

  const rawSegments: Array<SilanInterleavedSegment> = [];
  let textPos = 0;
  for (let i = 0; i < sortedBuckets.length; i += 1) {
    const bucket = sortedBuckets[i]!;
    if (bucket.offset > textPos) {
      const slice = text.slice(textPos, bucket.offset);
      if (slice.trim().length > 0) {
        rawSegments.push({
          kind: "text",
          key: `text-${textPos}-${bucket.offset}`,
          start: textPos,
          end: bucket.offset,
          text: slice,
          isLast: false,
        });
      }
      textPos = bucket.offset;
    }
    const isActiveTail = i === sortedBuckets.length - 1;
    const nextTextBound = sortedBuckets[i + 1]?.offset ?? text.length;
    const hasVisibleTextAfter = text.slice(bucket.offset, nextTextBound).trim().length > 0;
    rawSegments.push({
      kind: "trace",
      key: `trace-${bucket.offset}`,
      offset: bucket.offset,
      activity: bucket.activity,
      ...(bucket.liveReasoning ? { liveReasoning: bucket.liveReasoning } : {}),
      ...(bucket.liveTools.length > 0 ? { liveTools: bucket.liveTools } : {}),
      isActiveTail,
      hasVisibleTextAfter,
    });
  }

  if (textPos < text.length) {
    const tail = text.slice(textPos);
    if (tail.trim().length > 0) {
      rawSegments.push({
        kind: "text",
        key: `text-${textPos}-${text.length}`,
        start: textPos,
        end: text.length,
        text: tail,
        isLast: false,
      });
    }
  }

  let lastTextIndex = -1;
  for (let i = rawSegments.length - 1; i >= 0; i -= 1) {
    if (rawSegments[i]!.kind === "text") {
      lastTextIndex = i;
      break;
    }
  }

  const segments = rawSegments.map((segment, index) =>
    segment.kind === "text" && index === lastTextIndex ? { ...segment, isLast: true } : segment,
  );

  return { isInterleaved: true, segments };
}
