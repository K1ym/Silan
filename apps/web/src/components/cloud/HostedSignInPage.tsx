import { T, useGT, useLocale } from "gt-react";
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { persistGTLocale } from "../../i18n/runtime";
import { cn } from "../../lib/utils";
import { SilanCoverFlower, SilanWordmark } from "../../silan/onboarding/SilanBrandMarks";
import "../../silan/onboarding/silanOnboarding.css";
import { retryClerkLoad } from "../clerk/clerkLoadFailure";
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { SilanCornerMarkSvg, SilanCornerWatermark } from "./hostedBrandMarks";
import "./hostedFourStates.css";

/** Quiet full-page loader shown briefly on hosted web while Clerk resolves session state. */
export function HostedAuthLoadingScreen() {
  const gt = useGT();
  const host = typeof window !== "undefined" ? window.location.host : "";

  return (
    <div data-silan-hosted-loading="">
      <div data-silan-hosted-load-frame="">
        <SilanCornerWatermark className="hidden size-50 sm:block md:size-65" />
        <div data-silan-hosted-load-stack="" className="relative z-10 flex flex-col items-center">
          <SilanCornerMarkSvg size={64} animated />
          <div
            data-silan-wordmark=""
            className="mt-4 text-lg leading-none tracking-tight text-foreground sm:text-xl md:text-2xl"
          >
            Silan
          </div>
          <div className="mt-2 text-xs text-muted-foreground">{gt("Opening…")}</div>
        </div>
        {host ? (
          <div className="absolute bottom-6 font-mono text-2xs text-muted-foreground/75">
            {host}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 1A cobalt cover shown on hosted web (`app.silan.io`) before signing in.
 * Reuses `main[data-silan-onboarding="cover"]` visual language with official brand marks.
 */
export function HostedSignInPage({
  loadFailed = false,
  onRetry = retryClerkLoad,
  onSignIn,
  onBrowsePreview,
}: {
  readonly loadFailed?: boolean;
  readonly onRetry?: () => void;
  readonly onSignIn?: () => void;
  readonly onBrowsePreview?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  return (
    <>
      <main
        data-silan-onboarding="cover"
        data-silan-hosted-cover=""
        data-silan-stage-fade=""
        className="relative flex h-dvh min-h-0 w-full flex-col justify-between overflow-hidden bg-(--silan-cover-bg) px-6 pt-8 pb-11 text-(--silan-cover-fg) ring-1 ring-inset ring-(--silan-cover-border) sm:px-14 sm:pt-12 sm:pb-16 lg:px-24 lg:pt-13.5 lg:pb-21.5"
      >
        <div className="relative z-10 flex items-center justify-between">
          <div
            role="group"
            aria-label={gt("Language")}
            className="inline-flex items-center gap-3.5 text-xs leading-4"
          >
            <button
              type="button"
              data-silan-cover-lang=""
              aria-pressed={isChinese}
              onClick={() => persistGTLocale("zh")}
              className={cn(
                "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
                isChinese
                  ? "font-medium text-(--silan-cover-fg)"
                  : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
              )}
            >
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
              中文
            </button>
            <button
              type="button"
              data-silan-cover-lang=""
              aria-pressed={!isChinese}
              onClick={() => persistGTLocale("en")}
              className={cn(
                "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
                !isChinese
                  ? "font-medium text-(--silan-cover-fg)"
                  : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
              )}
            >
              <span className="sm:hidden">EN</span>
              <span className="hidden sm:inline">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
                English
              </span>
            </button>
          </div>
        </div>

        <div className="relative z-10 max-w-140">
          <div className="sm:hidden">
            <SilanWordmark height={40} className="text-(--silan-cover-fg)" />
          </div>
          <div className="hidden sm:block">
            <SilanWordmark height={64} className="text-(--silan-cover-fg)" />
          </div>

          <p className="mt-2.5 text-sm leading-5.5 font-normal text-(--silan-cover-muted) sm:mt-4 sm:text-base sm:leading-6">
            <T context="hosted cover subtitle">Connect the computers running Silan</T>
          </p>

          {loadFailed ? (
            <div
              data-silan-signin-error=""
              className="mt-5 flex max-w-105 flex-col gap-3 rounded-xl bg-white/12 p-4 ring-1 ring-inset ring-white/18"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangleIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-(--silan-cover-fg)"
                  strokeWidth={1.6}
                />
                <div className="min-w-0 flex-1">
                  <h1 className="m-0 text-sm leading-5 font-medium text-(--silan-cover-fg)">
                    <T>Can&apos;t reach sign-in service</T>
                  </h1>
                  <p className="mt-1 mb-0 text-xs leading-4.5 text-(--silan-cover-muted)">
                    <T>
                      A network or proxy restriction may be blocking the account service. Silan on
                      your computer is unaffected.
                    </T>
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-(--silan-cover-fg) px-4 text-xs leading-4 font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border)"
                >
                  <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                  <T>Retry</T>
                </button>
                {onBrowsePreview ? (
                  <button
                    type="button"
                    onClick={onBrowsePreview}
                    className="cursor-pointer text-xs leading-4 text-(--silan-cover-subtle) underline decoration-white/36 underline-offset-4 transition-colors hover:text-(--silan-cover-fg) focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)"
                  >
                    <T context="hosted cover browse first">Explore first</T>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setPairingOpen(true)}
                  className="cursor-pointer text-xs leading-4 text-(--silan-cover-subtle) underline decoration-white/36 underline-offset-4 transition-colors hover:text-(--silan-cover-fg) focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)"
                >
                  <T>Connect with pairing code</T>
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-6 flex flex-col gap-3 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center sm:gap-5">
              <button
                type="button"
                data-silan-hosted-signin-btn=""
                onClick={onSignIn}
                className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-lg bg-(--silan-cover-fg) px-6 text-sm leading-5 font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border) sm:w-auto"
              >
                <T context="hosted cover sign in button">Sign in to Silan Connect</T>
              </button>
              {onBrowsePreview ? (
                <button
                  type="button"
                  data-silan-hosted-preview-btn=""
                  onClick={onBrowsePreview}
                  className="cursor-pointer text-center text-sm leading-5 text-(--silan-cover-subtle) underline decoration-white/36 underline-offset-4 transition-colors hover:text-(--silan-cover-fg) focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg) sm:text-left"
                >
                  <T context="hosted cover browse first">Explore first</T>
                </button>
              ) : null}
            </div>
          )}

          <p className="mt-4 text-xs leading-4.5 text-(--silan-cover-faint)">
            <T context="hosted cover no sign in hint">
              You can&apos;t connect a computer without signing in.
            </T>
          </p>
        </div>

        <SilanCoverFlower className="absolute -top-22 -right-22 size-56 text-(--silan-cover-fg) opacity-92 sm:-top-65 sm:-right-65 sm:size-155 sm:opacity-96" />
      </main>

      {pairingOpen ? (
        <AddEnvironmentDialog
          open
          routeTarget={null}
          error={pairingError}
          savedEnvironments={[]}
          showTrigger={false}
          initialAdvancedOpen
          onOpenChange={setPairingOpen}
          onErrorChange={setPairingError}
        />
      ) : null}
    </>
  );
}
