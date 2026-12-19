import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Badge({
  tone = "neutral",
  pill = false,
  mono = false,
  className,
  children,
}: {
  tone?: "neutral" | "accent" | "green" | "amber" | "red";
  pill?: boolean;
  mono?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 text-micro",
        pill ? "rounded-full px-2" : "rounded-badge",
        mono && "font-mono",
        tone === "neutral" && "bg-inset text-ink-3",
        tone === "accent" && "bg-accent-tint text-accent-ink",
        tone === "green" && "bg-green-tint text-green",
        tone === "amber" && "bg-amber-tint text-amber",
        tone === "red" && "bg-red-tint text-red",
        className,
      )}
    >
      {children}
    </span>
  );
}
