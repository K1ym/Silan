import { SignIn } from "@clerk/react";
import { T, useGT, useLocale } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  DownloadIcon,
  RefreshCwIcon,
  ShieldIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { DESKTOP_DOWNLOAD_URL } from "../../branding";
import { persistGTLocale } from "../../i18n/runtime";
import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { resolveClerkSignInProps } from "../clerk/authRedirect";
import { hostedInlineClerkAppearance } from "../clerk/clerkAppearance";
import { retryClerkLoad } from "../clerk/clerkLoadFailure";
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { Button } from "../ui/button";
import {
  SILAN_CONNECT_HELP_URL,
  SilanCornerMarkSvg,
  SilanCornerWatermark,
} from "./hostedBrandMarks";
import "./hostedFourStates.css";

/** Quiet full-page loader shown briefly on hosted web while Clerk resolves session state. */
export function HostedAuthLoadingScreen() {
  const gt = useGT();
  const host = typeof window !== "undefined" ? window.location.host : "";

  return (
    <div data-silan-hosted-loading="">
      <div data-silan-hosted-load-frame="">
        <SilanCornerWatermark className="size-35 sm:size-50 md:size-65" />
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

export function HostedSignInPage({
  loadFailed = false,
  onRetry = retryClerkLoad,
  renderSignIn,
}: {
  readonly loadFailed?: boolean;
  readonly onRetry?: () => void;
  readonly renderSignIn?: () => ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const signInProps =
    typeof window !== "undefined" ? resolveClerkSignInProps(window.location.href, false) : {};

  return (
    <div data-silan-hosted-signin="">
      <div data-silan-hosted-signin-art="">
        <img
          src="/hands.webp"
          alt={gt("Hands holding forget-me-not, oil on canvas")}
          data-silan-hosted-signin-img=""
        />
        <span data-silan-hosted-plate-tag="" aria-hidden="true">
          {gt("Hands holding forget-me-not · Oil on canvas")}
        </span>
      </div>

      <section data-silan-hosted-signin-paper="" aria-label={gt("Sign in to Silan")}>
        <header className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2 text-foreground">
            <SilanCornerMarkSvg size={22} />
            <span data-silan-wordmark="" className="text-xl leading-none tracking-tight">
              Silan
            </span>
          </span>

          <div role="group" aria-label={gt("Language")} data-silan-hosted-lang="">
            <button
              type="button"
              data-silan-hosted-lang-btn=""
              aria-pressed={isChinese}
              onClick={() => persistGTLocale("zh")}
            >
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
              中文
            </button>
            <button
              type="button"
              data-silan-hosted-lang-btn=""
              aria-pressed={!isChinese}
              onClick={() => persistGTLocale("en")}
            >
              EN
            </button>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center py-6">
          {loadFailed ? (
            <div className="flex w-full max-w-90 flex-col gap-3.5" data-silan-signin-error="">
              <div className="mb-1">
                <h1
                  data-silan-wordmark=""
                  className="text-2xl leading-tight font-medium tracking-tight text-foreground"
                >
                  <T>Can&apos;t reach sign-in service</T>
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  <T>
                    A network or proxy restriction may be blocking the account service. Silan on
                    your computer is unaffected.
                  </T>
                </p>
              </div>

              <div data-silan-hosted-err-box="">
                <div className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground sm:text-sm">
                  <AlertTriangleIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-silan-ochre"
                    strokeWidth={1.6}
                  />
                  <span>
                    <T>
                      Check your network or proxy and try again. Using Silan on your own computer
                      doesn&apos;t require signing in.
                    </T>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={onRetry}>
                    <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                    <T>Retry</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />
                    }
                  >
                    <DownloadIcon aria-hidden="true" className="size-3.5" />
                    <T>Download desktop app</T>
                  </Button>
                </div>
              </div>

              <div className="text-center text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => setPairingOpen(true)}
                  className="cursor-pointer font-medium text-primary transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Connect with pairing code</T>
                </button>
              </div>
            </div>
          ) : (
            <div data-silan-hosted-signin-clerk="" className="flex flex-col gap-4">
              {renderSignIn ? (
                renderSignIn()
              ) : (
                <SignIn routing="hash" {...signInProps} appearance={hostedInlineClerkAppearance} />
              )}

              <div className="text-center text-xs text-muted-foreground">
                <T>Haven&apos;t installed Silan yet?</T>{" "}
                <a
                  href={DESKTOP_DOWNLOAD_URL}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                >
                  <T>Download desktop app</T>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                </a>
              </div>
            </div>
          )}
        </main>

        <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground sm:justify-between">
          <span className="inline-flex items-center gap-1.5">
            <ShieldIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
            <T>Conversations and files stay only on your own computer</T>
          </span>
          <span className="hidden items-center gap-2 sm:inline-flex">
            <a
              href={SILAN_CONNECT_HELP_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="transition-colors hover:text-foreground"
            >
              <T>Help</T>
            </a>
            <span aria-hidden="true">·</span>
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="transition-colors hover:text-foreground"
            >
              <T>Privacy</T>
            </a>
          </span>
        </footer>
      </section>

      <AddEnvironmentDialog
        open={pairingOpen}
        routeTarget={null}
        error={pairingError}
        savedEnvironments={[]}
        showTrigger={false}
        initialAdvancedOpen
        onOpenChange={setPairingOpen}
        onErrorChange={setPairingError}
      />
    </div>
  );
}
