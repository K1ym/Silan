import * as Schema from "effect/Schema";

const aliceWorkingArtifacts = ["reply", "document", "statusDraft", "code"] as const;
const aliceWorkingDimensions = {
  format: ["bullets", "paragraphs", "table"],
  length: ["brief", "standard", "detailed"],
  language: ["zh", "en", "match"],
} as const;
export const aliceInferenceCategories = [
  "personal",
  "identity",
  "emotion",
  "health",
  "relationship",
  "finances",
  "belief",
  "thirdParty",
] as const;

type Artifact = (typeof aliceWorkingArtifacts)[number];
type Dimension = keyof typeof aliceWorkingDimensions;
export type AliceWorkingRuleKey = `${Artifact}.${Dimension}`;
export const aliceWorkingRuleKeys = aliceWorkingArtifacts.flatMap((artifact) =>
  (Object.keys(aliceWorkingDimensions) as Dimension[]).map(
    (dimension): AliceWorkingRuleKey => `${artifact}.${dimension}`,
  ),
);
export const AliceWorkingRuleKey = Schema.Literals(aliceWorkingRuleKeys);
export const aliceWorkingRuleValues = Object.values(aliceWorkingDimensions).flat();
export const AliceWorkingRuleValue = Schema.Literals(aliceWorkingRuleValues);
export type AliceWorkingRuleValue = typeof AliceWorkingRuleValue.Type;

export interface AliceWorkingDefault {
  readonly artifact: Artifact;
  readonly dimension: Dimension;
  readonly value: AliceWorkingRuleValue;
  readonly basis: "inferred" | "stated";
}

export const AliceInferenceCategory = Schema.Literals(aliceInferenceCategories);
export type AliceInferenceCategory = typeof AliceInferenceCategory.Type;

export function workingRuleParts(key: AliceWorkingRuleKey) {
  const [artifact, dimension] = key.split(".") as [Artifact, Dimension];
  return { artifact, dimension };
}

export function isWorkingRuleValue(key: AliceWorkingRuleKey, value: AliceWorkingRuleValue) {
  return (aliceWorkingDimensions[workingRuleParts(key).dimension] as readonly string[]).includes(
    value,
  );
}
