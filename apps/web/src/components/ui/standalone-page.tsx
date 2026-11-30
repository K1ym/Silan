import type { ReactNode } from "react";

import { APP_BASE_NAME } from "../../branding";
import { isElectron } from "../../env";
import { SilanWordmark } from "../../silan/onboarding/SilanBrandMarks";

export function StandalonePage({ children }: { readonly children: ReactNode }) {
  return (
    // The page owns scrolling because root cannot scroll; safe centering keeps oversized cards top-aligned.
    <div className="relative flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground sm:px-6">
      {isElectron ? (
        <div
          aria-hidden="true"
          className="drag-region fixed inset-x-0 top-0 z-10 h-11 wco:pr-(--workspace-native-controls-inset)"
        />
      ) : null}
      <section className="w-full max-w-xl rounded-xl border border-silan-line bg-card p-6">
        {children}
      </section>
    </div>
  );
}

export function StandalonePageHeader({
  context,
  title,
  description,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
        <span className="flex items-baseline gap-1.5" role="img" aria-label={APP_BASE_NAME}>
          <SilanWordmark className="h-5 w-auto shrink-0 text-foreground" aria-hidden />
        </span>
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1 className="mt-6 text-xl leading-tight font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </>
  );
}
