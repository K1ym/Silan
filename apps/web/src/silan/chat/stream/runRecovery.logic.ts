import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanRunFailureAction } from "../../../components/silan/SilanConversation.logic";
import { silanSettingsSearch } from "../../shell/silanNavigation";

type SilanFailureLinkAction = Extract<
  SilanRunFailureAction,
  "settings" | "changeModel" | "raiseLimit"
>;

type SilanFailureActionTarget =
  | {
      readonly kind: "navigate";
      readonly to: "/settings/silan-model";
      readonly search: ReturnType<typeof silanSettingsSearch>;
      readonly hash: string;
    }
  | {
      readonly kind: "openModelPicker";
    };

export function resolveSilanFailureActionTarget(input: {
  readonly action: SilanFailureLinkAction;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly hasInPlaceModelPicker: boolean;
}): SilanFailureActionTarget {
  if (input.action === "changeModel" && input.hasInPlaceModelPicker) {
    return { kind: "openModelPicker" };
  }
  return {
    kind: "navigate",
    to: "/settings/silan-model",
    search: silanSettingsSearch(input.explicitEnvironmentId),
    hash: "silan-model",
  };
}

export function shouldRetryAsResendWithModelOverride(input: {
  readonly runModel?: string | undefined;
  readonly overrideModel?: string | undefined;
}): boolean {
  const override = input.overrideModel?.trim();
  if (!override) return false;
  return override !== input.runModel?.trim();
}
