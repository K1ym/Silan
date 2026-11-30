import { useEffect, useRef, useState } from "react";

import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { sliceSilanCodePoints, stepSilanStreamBuffer } from "../thinking/SilanTurnTrace.logic";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function useSilanStreamBuffer(
  targetText: string,
  runActive: boolean,
): {
  readonly displayedText: string;
  readonly isDraining: boolean;
} {
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const codePoints = Array.from(targetText);
  const targetLen = codePoints.length;
  const targetPrefix = targetText.slice(0, 16);

  const [streamState, setStreamState] = useState(() => ({
    displayedLen: runActive ? 0 : targetLen,
    wasActive: runActive,
    prevPrefix: targetPrefix,
  }));
  const carryRef = useRef(0);

  if (reducedMotion) {
    if (streamState.displayedLen !== targetLen || streamState.wasActive) {
      setStreamState({
        displayedLen: targetLen,
        wasActive: false,
        prevPrefix: targetPrefix,
      });
    }
  } else if (runActive && !streamState.wasActive) {
    setStreamState({
      displayedLen: streamState.displayedLen > targetLen ? targetLen : streamState.displayedLen,
      wasActive: true,
      prevPrefix: targetPrefix,
    });
  } else if (!runActive && !streamState.wasActive && streamState.displayedLen !== targetLen) {
    setStreamState({
      displayedLen: targetLen,
      wasActive: false,
      prevPrefix: targetPrefix,
    });
  } else if (
    targetLen < streamState.displayedLen ||
    (streamState.prevPrefix.length > 0 && !targetText.startsWith(streamState.prevPrefix))
  ) {
    setStreamState({
      displayedLen: runActive ? Math.min(streamState.displayedLen, targetLen) : targetLen,
      wasActive: runActive,
      prevPrefix: targetPrefix,
    });
  } else if (!runActive && streamState.wasActive && streamState.displayedLen >= targetLen) {
    setStreamState({
      displayedLen: targetLen,
      wasActive: false,
      prevPrefix: targetPrefix,
    });
  } else if (streamState.prevPrefix !== targetPrefix) {
    setStreamState({
      ...streamState,
      prevPrefix: targetPrefix,
    });
  }

  const needsDrain =
    !reducedMotion && streamState.displayedLen < targetLen && (runActive || streamState.wasActive);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances constant-pace streaming character buffer on animation frames and stops completely once settled
  useEffect(() => {
    if (!needsDrain) {
      carryRef.current = 0;
      return;
    }
    let rafId = 0;
    let lastTs: number | null = null;

    const step = (ts: number) => {
      const deltaMs = lastTs === null ? 16 : ts - lastTs;
      lastTs = ts;
      setStreamState((current) => {
        const next = stepSilanStreamBuffer({
          targetLength: targetLen,
          displayedLength: current.displayedLen,
          carry: carryRef.current,
          deltaMs,
          runActive,
          reducedMotion: false,
        });
        carryRef.current = next.carry;
        if (next.draining) {
          rafId = requestAnimationFrame(step);
        }
        return {
          ...current,
          displayedLen: next.displayedLength,
          wasActive: runActive || next.draining,
        };
      });
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [needsDrain, runActive, targetLen]);

  const effectiveLen =
    reducedMotion || (!runActive && !streamState.wasActive) ? targetLen : streamState.displayedLen;
  return {
    displayedText: sliceSilanCodePoints(codePoints, targetText, effectiveLen),
    isDraining: effectiveLen < targetLen && (runActive || streamState.wasActive),
  };
}
