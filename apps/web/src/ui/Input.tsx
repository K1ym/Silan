import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  uiSize?: "xs" | "sm" | "md";
  mono?: boolean;
  tone?: "page" | "field" | "surface" | "canvas";
};

/**
 * Unified Silan Input primitive — replaces hand-rolled `<input>` styling across all features.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { uiSize = "md", mono = false, tone = "field", className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        "w-full rounded-control border border-line text-ink placeholder:text-ink-3 outline-none transition-colors focus:border-line-strong disabled:opacity-50",
        tone === "page" && "bg-page",
        tone === "field" && "bg-field",
        tone === "surface" && "bg-surface",
        tone === "canvas" && "bg-canvas",
        uiSize === "xs" && "h-7 px-2 text-meta",
        uiSize === "sm" && "h-8 px-2.5 text-ui",
        uiSize === "md" && "h-8.5 px-3 text-ui",
        mono && "font-mono text-meta",
        className,
      )}
      {...props}
    />
  );
});
