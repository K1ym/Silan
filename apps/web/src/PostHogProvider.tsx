import { PostHogProvider as PostHogReactProvider } from "@posthog/react";
import type { ReactNode } from "react";

import { APP_VERSION } from "./branding";

const posthogKey = import.meta.env.VITE_PUBLIC_POSTHOG_KEY?.trim();
const posthogHost = import.meta.env.VITE_PUBLIC_POSTHOG_HOST?.trim();

function missingConfigurationMessage(variable: string) {
  return `${variable} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${variable} is configured`;
}

export function PostHogProvider({
  children,
  identity,
}: {
  readonly children: ReactNode;
  readonly identity?: ReactNode;
}) {
  if (!posthogKey) {
    if (import.meta.env.DEV) {
      throw new Error(missingConfigurationMessage("VITE_PUBLIC_POSTHOG_KEY"));
    }
    return children;
  }

  if (!posthogHost) {
    if (import.meta.env.DEV) {
      throw new Error(missingConfigurationMessage("VITE_PUBLIC_POSTHOG_HOST"));
    }
    return children;
  }

  return (
    <PostHogReactProvider
      apiKey={posthogKey}
      options={{
        api_host: posthogHost,
        capture_exceptions: true,
        debug: import.meta.env.DEV,
        logs: {
          serviceName: "t3code-web",
          environment: import.meta.env.DEV
            ? "development"
            : import.meta.env.VITE_RELEASE_CHANNEL?.trim() || "production",
          serviceVersion: APP_VERSION,
        },
      }}
    >
      {identity}
      {children}
    </PostHogReactProvider>
  );
}
