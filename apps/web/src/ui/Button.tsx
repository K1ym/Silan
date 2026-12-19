import type { ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

/**
 * Clean-adopted Beautiful UI Button with strict 6px architectural control radius
 * and unified type-scale tokens.
 */
export const buttonVariants = cva(
  [
    "inline-flex items-center justify-center font-medium select-none whitespace-nowrap",
    "transition-[transform,translate,scale,background-color,color,opacity] duration-fast ease-out",
    "active:scale-[0.97] disabled:opacity-45 disabled:pointer-events-none",
  ].join(" "),
  {
    variants: {
      variant: {
        primary: "bg-ink text-surface hover:opacity-90 shadow-btn-primary",
        secondary: "bg-surface text-ink shadow-btn hover:bg-inset",
        ghost: "bg-hover-2 text-ink hover:bg-line-strong",
        quiet: "text-ink-2 hover:bg-hover hover:text-ink",
      },
      size: {
        xs: "h-6 rounded-control px-2 text-meta leading-none gap-1",
        sm: "h-7 rounded-control px-2.5 text-ui leading-none gap-1.5 max-sm:h-9 max-sm:px-3",
        md: "h-8 rounded-control px-3.5 text-ui leading-none gap-1.5 max-sm:h-10",
      },
    },
    defaultVariants: { variant: "secondary", size: "sm" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;

export function Button({ variant, size, className, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
