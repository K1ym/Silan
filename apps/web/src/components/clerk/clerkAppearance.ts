import type { ClerkProviderProps } from "@clerk/react";

// Scoped to auth flows: UserProfile reuses formButtonPrimary for destructive confirmations.
const authFlowElements = {
  formButtonPrimary:
    "min-h-10 h-auto w-full whitespace-normal py-2 border-0 bg-silan-action bg-none text-sm font-medium text-silan-action-foreground shadow-none hover:bg-silan-action-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
};

export const clerkAppearance = {
  // index.css orders this layer below components and utilities so the element classes below win.
  cssLayerName: "clerk",
  options: { shimmer: false },
  variables: {
    borderRadius: "0.5rem",
    // Clerk reuses its primary color for filled buttons and bare links.
    colorPrimary: "var(--update-foreground)",
    colorPrimaryForeground: "var(--card)",
    colorDanger: "var(--error)",
    colorSuccess: "var(--success)",
    colorWarning: "var(--warning)",
    colorNeutral: "var(--contrast-foreground)",
    colorForeground: "var(--contrast-foreground)",
    // Clerk's muted token fills the footer; derive an opaque surface instead of stock dark translucency.
    colorMuted: "color-mix(in srgb, var(--card) 98%, var(--contrast-foreground))",
    colorMutedForeground: "var(--contrast-muted-foreground)",
    colorBackground: "var(--card)",
    colorInputForeground: "var(--contrast-foreground)",
    colorInput: "var(--secondary)",
    colorRing: "var(--ring)",
  },
  elements: {
    modalBackdrop: "dialog-backdrop z-50",
    modalContent: "max-w-[calc(100vw-2rem)]",
    cardBox: "max-w-[calc(100vw-2rem)] rounded-xl border-0 bg-popover shadow-silan-overlay",
    card: "w-full border-0 bg-transparent shadow-none",
    footer: "bg-transparent bg-none",
    header: "items-start text-start",
    headerTitle: "text-xl font-semibold text-wrap break-words",
    headerSubtitle: "text-sm leading-relaxed text-muted-foreground text-wrap break-words",
    socialButtons: "flex flex-col gap-2.5 w-full",
    socialButtonsBlockButton:
      "box-border min-h-10 h-auto w-full rounded-lg border border-input bg-background px-3 py-2 text-sm font-medium text-foreground shadow-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    socialButtonsBlockButtonText:
      "whitespace-normal text-center text-sm font-medium leading-snug text-foreground",
    formFieldInput:
      "box-border h-10.5 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground shadow-none focus:border-primary focus:ring-2 focus:ring-inset focus:ring-primary/20",
    formFieldAction: "text-xs font-normal text-primary hover:underline",
    dividerLine: "bg-border",
    dividerText: "text-xs text-muted-foreground",
    identityPreview:
      "box-border min-h-9.5 h-auto w-full rounded-lg border border-border bg-silan-mist px-3 py-1.5 shadow-none",
    identityPreviewText: "min-w-0 break-all text-sm text-foreground",
    identityPreviewEditButton:
      "shrink-0 whitespace-nowrap text-xs font-medium text-primary hover:underline",
    otpCodeFieldInputs: "gap-1.5 sm:gap-2",
    otpCodeFieldInput:
      "box-border min-w-0 flex-1 h-12 max-sm:h-10 rounded-lg border border-input bg-background font-mono text-xl max-sm:text-base text-foreground shadow-none focus:border-primary focus:ring-2 focus:ring-inset focus:ring-primary/20",
    alertText: "whitespace-normal break-words text-xs leading-relaxed",
    buttonArrowIcon: "hidden",
    formFieldErrorText: { color: "var(--error-foreground)" },
    formFieldWarningText: { color: "var(--warning-foreground)" },
    formFieldSuccessText: { color: "var(--success-foreground)" },
    otpCodeFieldErrorText: { color: "var(--error-foreground)" },
    otpCodeFieldSuccessText: { color: "var(--success-foreground)" },
  },
  signIn: { elements: authFlowElements },
  signUp: { elements: authFlowElements },
} satisfies NonNullable<ClerkProviderProps["appearance"]>;

/** Inline hosted sign-in appearance: frameless on paper, aligned edges, Silan display heading. */
export const hostedInlineClerkAppearance = {
  ...clerkAppearance,
  elements: {
    ...clerkAppearance.elements,
    rootBox: "w-full",
    cardBox: "w-full max-w-none overflow-visible rounded-none border-0 bg-transparent shadow-none",
    card: "w-full gap-5 overflow-visible border-0 bg-transparent p-0 shadow-none",
    header: "items-start gap-1.5 text-start",
    headerTitle: "text-2xl font-medium tracking-tight leading-tight text-foreground text-wrap",
    footer: "border-0 bg-transparent bg-none pt-1 shadow-none",
    footerAction: "bg-transparent",
  },
} satisfies NonNullable<ClerkProviderProps["appearance"]>;
