import * as Schema from "effect/Schema";

const silanWorkingArtifacts = ["reply", "document", "statusDraft", "code"] as const;
const silanWorkingDimensions = {
  format: ["bullets", "paragraphs", "table"],
  length: ["brief", "standard", "detailed"],
  language: ["zh", "en", "match"],
} as const;
export const silanInferenceCategories = [
  "personal",
  "identity",
  "emotion",
  "health",
  "relationship",
  "finances",
  "belief",
  "thirdParty",
] as const;

type Artifact = (typeof silanWorkingArtifacts)[number];
type Dimension = keyof typeof silanWorkingDimensions;
export type SilanWorkingRuleKey = `${Artifact}.${Dimension}`;
export const silanWorkingRuleKeys = silanWorkingArtifacts.flatMap((artifact) =>
  (Object.keys(silanWorkingDimensions) as Dimension[]).map(
    (dimension): SilanWorkingRuleKey => `${artifact}.${dimension}`,
  ),
);
export const SilanWorkingRuleKey = Schema.Literals(silanWorkingRuleKeys);
export const silanWorkingRuleValues = Object.values(silanWorkingDimensions).flat();
export const SilanWorkingRuleValue = Schema.Literals(silanWorkingRuleValues);
export type SilanWorkingRuleValue = typeof SilanWorkingRuleValue.Type;

export interface SilanWorkingDefault {
  readonly artifact: Artifact;
  readonly dimension: Dimension;
  readonly value: SilanWorkingRuleValue;
  readonly basis: "inferred" | "stated";
}

export const SilanInferenceCategory = Schema.Literals(silanInferenceCategories);
export type SilanInferenceCategory = typeof SilanInferenceCategory.Type;

export function workingRuleParts(key: SilanWorkingRuleKey) {
  const [artifact, dimension] = key.split(".") as [Artifact, Dimension];
  return { artifact, dimension };
}

export function isWorkingRuleValue(key: SilanWorkingRuleKey, value: SilanWorkingRuleValue) {
  return (silanWorkingDimensions[workingRuleParts(key).dimension] as readonly string[]).includes(
    value,
  );
}
