import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const customTwMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        {
          text: [
            "micro",
            "meta",
            "ui",
            "base",
            "read",
            "subhead",
            "title",
            "heading",
            "display",
            "display-lg",
          ],
        },
      ],
      rounded: [
        {
          rounded: [
            "badge",
            "control",
            "row",
            "popover",
            "card",
            "drawer",
            "chin",
            "sheet",
            "composer",
            "composer-inner",
          ],
        },
        {
          "rounded-b": [
            "badge",
            "control",
            "row",
            "popover",
            "card",
            "drawer",
            "chin",
            "sheet",
            "composer",
          ],
        },
      ],
      shadow: [
        {
          shadow: [
            "hairline",
            "sheet",
            "btn",
            "btn-primary",
            "thumb",
            "chin",
            "rail-active",
            "card",
            "composer",
            "composer-focus",
            "raised",
            "overlay",
            "keycap",
            "pill",
            "pill-hover",
            "send",
          ],
        },
      ],
      "font-weight": [{ font: ["heading", "title"] }],
      duration: [{ duration: ["micro", "fast", "base", "sheet", "slow"] }],
      leading: [{ leading: ["display", "heading", "ui", "composer", "prose", "read"] }],
      tracking: [{ tracking: ["display", "heading", "caps"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
