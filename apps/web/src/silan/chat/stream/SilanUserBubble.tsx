import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../../lib/utils";

/** Shared Silan user-message bubble geometry (16/16/4/16px radius, 9/15px padding, mist fill). */
export const SILAN_USER_BUBBLE_CLASS =
  "rounded-2xl rounded-ee-sm bg-silan-mist px-3.75 py-2.25 text-foreground wrap-anywhere whitespace-pre-wrap";

export function SilanUserBubble({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      dir="auto"
      data-silan-prose=""
      data-silan-user-bubble=""
      className={cn(SILAN_USER_BUBBLE_CLASS, className)}
      {...props}
    />
  );
}
