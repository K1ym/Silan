import { useClerk } from "@clerk/react";

import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";
import { retryClerkLoad } from "./clerkLoadFailure";

export function useT3ConnectAuthPrompt() {
  const clerk = useClerk();
  const openAuthPromptForEmail = (emailAddress?: string) => {
    if (clerk.status === "error") {
      retryClerkLoad();
      return;
    }
    const trimmed = emailAddress?.trim();
    const baseProps = resolveClerkSignInProps(window.location.href, isElectron);
    clerk.openSignIn({
      ...baseProps,
      ...(trimmed ? { initialValues: { emailAddress: trimmed } } : {}),
    });
  };
  const openAuthPrompt = () => {
    openAuthPromptForEmail();
  };
  return { openAuthPrompt, openAuthPromptForEmail };
}
