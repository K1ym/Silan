import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanCredentialId,
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { SilanCredentialRequestCard } from "./SilanCredentialRequestCard";

const ENV_ID = EnvironmentId.make("env-cred-card");
const SCOPE_ID = SilanScopeId.make("owner");
const PRINCIPAL_ID = SilanPrincipalId.make("owner-1");
const CONV_ID = SilanConversationId.make("conv-cred");
const SPACE_ID = SilanSpaceId.make("space-deploy");

function fakeSecret(prefix: string, body: string): string {
  return [prefix, body].join("");
}

const mocks = vi.hoisted(() => ({
  answerCalls: [] as Array<unknown>,
  answerResult: null as unknown,
}));

vi.mock("../../../state/silan", () => {
  const allowAtom = Atom.make(true);
  return {
    silan: {
      answerCredentialRequest: {
        _tag: "answerCredentialRequest",
        label: "silan-answer-credential-request",
        permissionAtom: () => allowAtom,
      },
    },
  };
});

vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { readonly _tag?: string }) => async (payload: { readonly input?: unknown }) => {
      if (command._tag === "answerCredentialRequest") {
        mocks.answerCalls.push(payload.input);
        return { _tag: "Success" as const, value: mocks.answerResult };
      }
      return { _tag: "Success" as const, value: {} };
    },
}));

function makePendingRequest(): SilanCredentialRequestRecord {
  return {
    id: SilanCredentialRequestId.make("req-cf-1"),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    conversationId: CONV_ID,
    runId: SilanRunId.make("run-cf-1"),
    spaceId: SPACE_ID,
    status: "pending",
    label: "Cloudflare API Token",
    reason: "Deploy docs to Cloudflare Pages.",
    serviceKind: "cloudflare",
    suggestedName: "Cloudflare Pages Token",
    suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
    suggestedScope: "space",
    saveMode: "vault",
    url: "https://dash.cloudflare.com/profile/api-tokens",
    credentialId: null,
    autoContinue: true,
    expiresAt: "2099-12-03T12:00:00.000Z",
    createdAt: IsoDateTime.make("2026-12-02T12:00:00.000Z"),
    resolvedAt: null,
  };
}

function makeSavedCredential(): SilanCredentialSummary {
  return {
    id: SilanCredentialId.make("cred-cf-1"),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    principalId: PRINCIPAL_ID,
    spaceId: SPACE_ID,
    name: "Cloudflare Pages Token",
    slug: "cloudflare-pages",
    serviceKind: "cloudflare",
    envVarName: "CLOUDFLARE_API_TOKEN",
    storageKind: "local",
    externalProviderId: null,
    externalReference: null,
    previewHint: "cfut_••••4e8a",
    allowedTargets: ["silanMcp", "work", "bot"],
    usagePolicy: "askBeforeUse",
    lastUsedAt: null,
    rotatedAt: null,
    revokedAt: null,
    expiresAt: null,
    createdAt: IsoDateTime.make("2026-12-02T12:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-02T12:00:00.000Z"),
  };
}

function setup() {
  mocks.answerCalls = [];
  mocks.answerResult = {
    request: { ...makePendingRequest(), status: "saved" as const },
    outcome: "answered" as const,
    credential: makeSavedCredential(),
  };
}

it("clears the write-only secret input on tab switch, submit, and decline without echoing plaintext", async () => {
  setup();
  const request = makePendingRequest();
  const spacesById = new Map([[SPACE_ID, { title: "Cloud Deploy" }]]);
  const secretToken = fakeSecret("cfut_", "7mP4kL9xR2vN8qW3zT6cB1yF5hJ0dS8a4e8a");

  await using screen = await render(
    <SilanCredentialRequestCard
      environmentId={ENV_ID}
      request={request}
      credentials={[]}
      spacesById={spacesById}
    />,
  );

  // Q5: 1Password / externalRef option must remain hidden.
  expect(screen.container.textContent).not.toContain("1Password");

  const secretInput = () =>
    screen.container.querySelector<HTMLInputElement>("input[type='password']");
  expect(secretInput()).not.toBeNull();
  expect(secretInput()?.getAttribute("autocomplete")).toBe("off");
  expect(secretInput()?.getAttribute("data-1p-ignore")).toBe("true");

  // 1. Switching away from "Enter new secret" clears the write-only input.
  await userEvent.fill(secretInput()!, secretToken);
  expect(secretInput()?.value).toBe(secretToken);

  await userEvent.click(screen.getByRole("button", { name: "Use existing credential" }));
  await userEvent.click(screen.getByRole("button", { name: "Enter new secret" }));
  expect(secretInput()?.value).toBe("");

  // 2. Submitting clears the write-only input and never echoes the raw secret in the DOM.
  await userEvent.fill(secretInput()!, secretToken);
  await userEvent.click(screen.getByRole("button", { name: "Save securely and continue" }));

  await vi.waitFor(() => {
    expect(mocks.answerCalls.length).toBe(1);
  });
  expect(secretInput()?.value).toBe("");
  expect(screen.container.textContent).not.toContain(secretToken);
  const firstCall = mocks.answerCalls[0] as {
    readonly reply: { readonly action: string; readonly secret: string };
  };
  expect(firstCall.reply.action).toBe("saveNew");
  expect(firstCall.reply.secret).toBe(secretToken);

  // 3. Declining clears any typed secret before sending decline.
  await userEvent.fill(secretInput()!, secretToken);
  expect(secretInput()?.value).toBe(secretToken);
  await userEvent.click(screen.getByRole("button", { name: "Not now" }));

  await vi.waitFor(() => {
    expect(mocks.answerCalls.length).toBe(2);
  });
  expect(secretInput()?.value).toBe("");
  const secondCall = mocks.answerCalls[1] as { readonly reply: { readonly action: string } };
  expect(secondCall.reply.action).toBe("decline");
});
