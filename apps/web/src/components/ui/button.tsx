import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

const TACTILE_PRESS_CLASS =
  "active:scale-[0.97] data-pressed:scale-[0.97] aria-disabled:active:scale-100 motion-reduce:active:scale-100 motion-reduce:data-pressed:scale-100";

const buttonVariants = cva(
  "[--control-icon-color:currentColor] [&_svg]:-mx-0.5 relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[var(--control-radius)] border font-medium text-base outline-none transition-[color,background-color,border-color,transform,scale] duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) motion-reduce:transition-[color,background-color,border-color] pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 sm:text-sm [&_svg:not([class*='text-'])]:text-[var(--control-icon-color)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 gap-1 rounded-md px-[calc(--spacing(2)-1px)] text-xs before:rounded-[calc(var(--radius-md)-1px)] [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-8 px-[calc(--spacing(3)-1px)] sm:h-7",
        icon: "size-9 sm:size-8",
        "icon-lg": "size-10 sm:size-9",
        "icon-micro":
          "size-5 rounded-sm p-0 before:rounded-[calc(var(--radius-sm)-1px)] [&_svg:not([class*='size-'])]:size-3",
        "icon-tiny": "size-4 p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 sm:size-7",
        "icon-sm-pill": "size-8 rounded-full before:rounded-full sm:size-7",
        "icon-xl":
          "size-11 sm:size-10 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        "icon-xs":
          "size-7 sm:size-6 not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-4 sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-[calc(--spacing(3.5)-1px)] sm:h-9",
        micro:
          "h-5 gap-1 rounded-sm px-[calc(--spacing(1.5)-1px)] text-[11px] before:rounded-[calc(var(--radius-sm)-1px)] sm:text-[11px] [&_svg:not([class*='size-'])]:size-3 sm:[&_svg:not([class*='size-'])]:size-3",
        multiline:
          "min-h-9 px-[calc(--spacing(3)-1px)] py-[calc(--spacing(1.5)-1px)] whitespace-normal sm:min-h-8",
        sm: "h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] sm:h-7",
        "sm-pill": "h-8 gap-1.5 rounded-full px-2.5 sm:h-7",
        "sm-multiline":
          "min-h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] py-[calc(--spacing(1)-1px)] whitespace-normal sm:min-h-7",
        xl: "h-11 px-[calc(--spacing(4)-1px)] text-lg sm:h-10 sm:text-base [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        xs: "h-7 gap-1 px-[calc(--spacing(2)-1px)] text-sm sm:h-6 sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default: [
          "border-transparent bg-silan-action text-silan-action-foreground [:hover,[data-pressed]]:bg-silan-action-hover",
          TACTILE_PRESS_CLASS,
        ],
        destructive: [
          "border-transparent bg-silan-danger text-white [:hover,[data-pressed]]:bg-silan-danger/90",
          TACTILE_PRESS_CLASS,
        ],
        "destructive-outline": [
          "border-transparent bg-silan-row text-destructive-foreground [:hover,[data-pressed]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        "destructive-text": [
          "[--control-icon-color:currentColor] border-transparent text-destructive-foreground [:hover,[data-pressed]]:bg-destructive/10 dark:[:hover,[data-pressed]]:bg-destructive/16",
          TACTILE_PRESS_CLASS,
        ],
        "primary-text": [
          "[--control-icon-color:currentColor] border-transparent text-primary [:hover,[data-pressed]]:bg-primary/10",
          TACTILE_PRESS_CLASS,
        ],
        ghost: [
          "[--control-icon-color:var(--contrast-muted-foreground)] border-transparent text-foreground [:hover]:bg-silan-row [[data-pressed],[data-popup-open],[aria-expanded=true]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        "ghost-muted": [
          "[--control-icon-color:currentColor] border-transparent text-muted-foreground [:hover,[data-pressed],[data-popup-open],[aria-expanded=true]]:text-foreground [:hover]:bg-silan-row [[data-pressed],[data-popup-open],[aria-expanded=true]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        "ghost-destructive": [
          "[--control-icon-color:currentColor] border-transparent text-muted-foreground [:hover]:bg-silan-row [:hover]:text-destructive-foreground [[data-pressed],[data-popup-open],[aria-expanded=true]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        glass: [
          "[--control-icon-color:var(--contrast-muted-foreground)] rounded-full border-transparent bg-silan-mist text-foreground before:rounded-full [:hover,[data-pressed]]:bg-silan-row",
          TACTILE_PRESS_CLASS,
        ],
        link: "border-transparent text-primary underline-offset-4 [:hover,[data-pressed]]:underline",
        "media-close": [
          "[--control-icon-color:currentColor] border-transparent bg-black/65 text-white shadow-sm ring-1 ring-white/20 [:hover,[data-pressed]]:bg-black/80 focus-visible:ring-white",
          TACTILE_PRESS_CLASS,
        ],
        "media-navigation": [
          "[--control-icon-color:currentColor] absolute top-1/2 z-20 -translate-y-1/2 border-transparent text-white/90 [:hover,[data-pressed]]:bg-white/10 [:hover,[data-pressed]]:text-white focus-visible:ring-white focus-visible:ring-offset-transparent",
          TACTILE_PRESS_CLASS,
        ],
        outline: [
          "[--control-icon-color:var(--contrast-muted-foreground)] border-transparent bg-silan-row text-foreground [:hover,[data-pressed]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        overlay: [
          "border-transparent bg-black/70 text-white/65 [:hover,[data-pressed]]:bg-black/90",
          TACTILE_PRESS_CLASS,
        ],
        secondary: [
          "border-transparent bg-silan-row text-foreground [:hover,[data-pressed]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
        "warning-outline": [
          "border-transparent bg-silan-row text-foreground [:hover,[data-pressed]]:bg-silan-row-on",
          TACTILE_PRESS_CLASS,
        ],
      },
    },
  },
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

function Button({ className, variant, size, render, ...props }: ButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const defaultProps = {
    className: cn(buttonVariants({ className, size, variant })),
    "data-slot": "button",
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export { Button, buttonVariants, type ButtonSize, type ButtonVariant };

const inlineButtonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium underline-offset-2 transition-colors duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) [text-align:var(--inline-button-text-align,center)] [white-space:var(--inline-button-white-space,nowrap)] hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-64",
  {
    defaultVariants: { tone: "default" },
    variants: {
      touchTarget: {
        padded: "pointer-coarse:min-h-11 pointer-coarse:px-1.5",
      },
      tone: {
        default: "text-primary",
        muted: "text-muted-foreground hover:text-foreground",
        destructive: "text-destructive-foreground hover:text-destructive-foreground",
        picker:
          "gap-1 text-foreground decoration-from-font underline-offset-4 data-popup-open:underline",
      },
    },
  },
);

export function InlineButton({
  className,
  tone,
  touchTarget,
  render,
  ...props
}: useRender.ComponentProps<"button"> & VariantProps<typeof inlineButtonVariants>) {
  const defaultProps = {
    className: cn(inlineButtonVariants({ tone, touchTarget }), className),
    "data-slot": "inline-button",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
