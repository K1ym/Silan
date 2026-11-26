import type { ClerkProviderProps } from "@clerk/react";

// Scoped to auth flows: UserProfile reuses formButtonPrimary for destructive confirmations.
const authFlowElements = {
  formButtonPrimary:
    "border-primary bg-primary bg-none text-primary-foreground shadow-xs shadow-primary/24 hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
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
    cardBox: "rounded-xl border-0 bg-popover shadow-silan-overlay",
    card: "border-0 bg-transparent shadow-none",
    footer: "bg-transparent bg-none",
    header: "items-start text-start",
    headerTitle: "text-xl font-semibold",
    headerSubtitle: "text-sm text-muted-foreground",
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

/** Inline hosted sign-in appearance: frameless on paper, with Silan OTP digit boxes. */
export const hostedInlineClerkAppearance = {
  ...clerkAppearance,
  elements: {
    ...clerkAppearance.elements,
    rootBox: "w-full",
    cardBox: "w-full max-w-none rounded-none border-0 bg-transparent shadow-none",
    card: "w-full gap-5 border-0 bg-transparent p-0 shadow-none",
    header: "items-start gap-1.5 text-start",
    headerTitle:
      "font-[family-name:var(--font-silan-display)] text-[26px] font-medium tracking-tight leading-tight text-foreground",
    headerSubtitle: "text-sm leading-relaxed text-muted-foreground",
    formFieldInput:
      "h-[42px] rounded-lg border border-input bg-background px-3 text-sm text-foreground shadow-none focus:border-primary focus:ring-2 focus:ring-inset focus:ring-primary/20",
    formFieldAction: "text-xs font-normal text-primary hover:underline",
    formButtonPrimary:
      "h-[42px] rounded-lg border-0 bg-silan-action bg-none text-sm font-medium text-silan-action-foreground shadow-none hover:bg-silan-action-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    socialButtons: "flex flex-col gap-2.5",
    socialButtonsBlockButton:
      "h-[40px] w-full rounded-lg border border-input bg-background px-3 text-sm font-medium text-foreground shadow-none hover:bg-silan-row",
    socialButtonsBlockButtonText: "text-sm font-medium text-foreground",
    dividerLine: "bg-border",
    dividerText: "text-xs text-muted-foreground",
    identityPreview: "h-[38px] rounded-lg border border-border bg-silan-mist px-3 shadow-none",
    identityPreviewText: "text-[13.5px] text-foreground",
    identityPreviewEditButton: "text-xs font-medium text-primary hover:underline",
    otpCodeFieldInputs: "gap-2",
    otpCodeFieldInput:
      "h-[52px] max-sm:h-[40px] rounded-lg border border-input bg-background font-mono text-xl max-sm:text-base text-foreground shadow-none focus:border-primary focus:ring-2 focus:ring-inset focus:ring-primary/20",
    footer: "border-0 bg-transparent bg-none pt-1 shadow-none",
    footerAction: "bg-transparent",
  },
} satisfies NonNullable<ClerkProviderProps["appearance"]>;
