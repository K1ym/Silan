import { describe, expect, it } from "vite-plus/test";

import {
  detectHighConfidenceSecrets,
  formatCredentialReference,
  substituteDetectedSecret,
  type DetectedSecretKind,
} from "./secretDetector.ts";

const fakeSecret = (prefix: string, body: string): string => prefix + body;

describe("detectHighConfidenceSecrets", () => {
  const positiveCases: ReadonlyArray<{
    readonly name: string;
    readonly input: string;
    readonly expectedKind: DetectedSecretKind;
    readonly expectedServiceKind: string;
    readonly expectedEnvVar: string | null;
    readonly expectedSecret: string;
  }> = [
    {
      name: "GitHub classic PAT (ghp_)",
      input: `Use ${fakeSecret("ghp_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh")} to push`,
      expectedKind: "github",
      expectedServiceKind: "github",
      expectedEnvVar: "GITHUB_TOKEN",
      expectedSecret: fakeSecret("ghp_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh"),
    },
    {
      name: "GitHub fine-grained PAT (github_pat_)",
      input: `token=${fakeSecret("github_pat_", "11AA7K2XQ0m9Np4Qr8St2U_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk")}`,
      expectedKind: "github",
      expectedServiceKind: "github",
      expectedEnvVar: "GITHUB_TOKEN",
      expectedSecret: fakeSecret(
        "github_pat_",
        "11AA7K2XQ0m9Np4Qr8St2U_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk",
      ),
    },
    {
      name: "OpenAI project key (sk-proj-)",
      input: `OPENAI_API_KEY=${fakeSecret("sk-proj-", "8Kj2mN9pQ4rS7tU1vW5xY3zA6bC0dE2fG8hI4jK9lM")}`,
      expectedKind: "openai",
      expectedServiceKind: "openai",
      expectedEnvVar: "OPENAI_API_KEY",
      expectedSecret: fakeSecret("sk-proj-", "8Kj2mN9pQ4rS7tU1vW5xY3zA6bC0dE2fG8hI4jK9lM"),
    },
    {
      name: "OpenAI legacy key with T3BlbkFJ marker",
      input: `key is ${fakeSecret("sk-", "9Kq3Lm8Np2Qr5St7Uv1WT3BlbkFJ4Yz6Ab0Cd3Ef8Gh2Jk9L")}`,
      expectedKind: "openai",
      expectedServiceKind: "openai",
      expectedEnvVar: "OPENAI_API_KEY",
      expectedSecret: fakeSecret("sk-", "9Kq3Lm8Np2Qr5St7Uv1WT3BlbkFJ4Yz6Ab0Cd3Ef8Gh2Jk9L"),
    },
    {
      name: "Anthropic API key (sk-ant-api03-)",
      input: `Here is ${fakeSecret("sk-ant-api03-", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk9Lm4Np")}`,
      expectedKind: "anthropic",
      expectedServiceKind: "anthropic",
      expectedEnvVar: "ANTHROPIC_API_KEY",
      expectedSecret: fakeSecret("sk-ant-api03-", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk9Lm4Np"),
    },
    {
      name: "AWS Access Key ID (AKIA)",
      input: `aws_access_key_id = ${fakeSecret("AKIA", "7K2M9Q4P8R3T6V1W")}`,
      expectedKind: "aws",
      expectedServiceKind: "aws",
      expectedEnvVar: "AWS_ACCESS_KEY_ID",
      expectedSecret: fakeSecret("AKIA", "7K2M9Q4P8R3T6V1W"),
    },
    {
      name: "Slack bot token (xoxb-)",
      input: `SLACK_BOT_TOKEN=${fakeSecret("xoxb-", "482910472819-739104827193-9Kq3Lm8Np2Qr5St7Uv1Wx4Yz")}`,
      expectedKind: "slack",
      expectedServiceKind: "generic",
      expectedEnvVar: "SLACK_TOKEN",
      expectedSecret: fakeSecret("xoxb-", "482910472819-739104827193-9Kq3Lm8Np2Qr5St7Uv1Wx4Yz"),
    },
    {
      name: "Stripe live secret key (sk_live_)",
      input: `charge with ${fakeSecret("sk_live_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E")}`,
      expectedKind: "stripe",
      expectedServiceKind: "generic",
      expectedEnvVar: "STRIPE_SECRET_KEY",
      expectedSecret: fakeSecret("sk_live_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E"),
    },
    {
      name: "Stripe restricted live key (rk_live_)",
      input: `use ${fakeSecret("rk_live_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E")} for readonly`,
      expectedKind: "stripe",
      expectedServiceKind: "generic",
      expectedEnvVar: "STRIPE_SECRET_KEY",
      expectedSecret: fakeSecret("rk_live_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E"),
    },
    {
      name: "Google API key (AIza)",
      input: `maps key ${fakeSecret("AIza", "SyD9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E")}`,
      expectedKind: "google",
      expectedServiceKind: "generic",
      expectedEnvVar: "GOOGLE_API_KEY",
      expectedSecret: fakeSecret("AIza", "SyD9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E"),
    },
    {
      name: "npm access token (npm_)",
      input: `publish with ${fakeSecret("npm_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh")}`,
      expectedKind: "npm",
      expectedServiceKind: "npm",
      expectedEnvVar: "NPM_TOKEN",
      expectedSecret: fakeSecret("npm_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh"),
    },
    {
      name: "PyPI token (pypi-AgEI)",
      input: fakeSecret("pypi-", "AgEIcHlwaS5vcmcCJDM5S3EzTG04TnAyUXI1U3Q3VXYxV3g0WXo2QWIwQ2Qz"),
      expectedKind: "pypi",
      expectedServiceKind: "generic",
      expectedEnvVar: "PYPI_API_TOKEN",
      expectedSecret: fakeSecret(
        "pypi-",
        "AgEIcHlwaS5vcmcCJDM5S3EzTG04TnAyUXI1U3Q3VXYxV3g0WXo2QWIwQ2Qz",
      ),
    },
    {
      name: "Cloudflare token with cfut_ prefix",
      input: "deploy with cfut_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh",
      expectedKind: "cloudflare",
      expectedServiceKind: "cloudflare",
      expectedEnvVar: "CLOUDFLARE_API_TOKEN",
      expectedSecret: "cfut_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh",
    },
    {
      name: "Cloudflare contextual 40-char env assignment",
      input: "CLOUDFLARE_API_TOKEN=9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk9",
      expectedKind: "cloudflare",
      expectedServiceKind: "cloudflare",
      expectedEnvVar: "CLOUDFLARE_API_TOKEN",
      expectedSecret: "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh2Jk9",
    },
    {
      name: "PEM private key block",
      input: [
        "Here is the key:",
        "-----BEGIN PRIVATE KEY-----",
        "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC7VJTUt9Us8cKj",
        "MzEfYyjiWA4R4/M2bS1+fWIcPm15A6K4n2pQ7rS9tU1vW5xY3zA6bC0dE2fG8hI4",
        "-----END PRIVATE KEY-----",
      ].join("\n"),
      expectedKind: "privateKey",
      expectedServiceKind: "generic",
      expectedEnvVar: null,
      expectedSecret: [
        "-----BEGIN PRIVATE KEY-----",
        "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC7VJTUt9Us8cKj",
        "MzEfYyjiWA4R4/M2bS1+fWIcPm15A6K4n2pQ7rS9tU1vW5xY3zA6bC0dE2fG8hI4",
        "-----END PRIVATE KEY-----",
      ].join("\n"),
    },
    {
      name: "Contextual high-entropy custom API key assignment",
      input: "ACME_SERVICE_API_KEY=9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E",
      expectedKind: "generic",
      expectedServiceKind: "generic",
      expectedEnvVar: "ACME_SERVICE_API_KEY",
      expectedSecret: "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E",
    },
  ];

  it.each(positiveCases)(
    "detects $name without exposing raw plaintext in the match metadata",
    ({ input, expectedKind, expectedServiceKind, expectedEnvVar, expectedSecret }) => {
      const matches = detectHighConfidenceSecrets(input);
      expect(matches).toHaveLength(1);
      const [match] = matches;
      expect(match).toBeDefined();
      expect(match!.kind).toBe(expectedKind);
      expect(match!.serviceKind).toBe(expectedServiceKind);
      expect(match!.suggestedEnvVar).toBe(expectedEnvVar);
      expect(input.slice(match!.start, match!.end)).toBe(expectedSecret);
      expect(JSON.stringify(match)).not.toContain(expectedSecret);
    },
  );

  const nearMissCases: ReadonlyArray<{ readonly name: string; readonly input: string }> = [
    { name: "short GitHub prefix", input: "ghp_short123" },
    {
      name: "repeated character GitHub placeholder",
      input: fakeSecret("ghp_", "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"),
    },
    {
      name: "example word inside GitHub token",
      input: fakeSecret("ghp_", "exampleTokenNotReal1234567890abcdef12"),
    },
    {
      name: "AWS official documentation example key",
      input: "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
    },
    { name: "too short AWS prefix", input: "AKIA7K2M9Q4P8R" },
    {
      name: "Stripe publishable key (pk_live_)",
      input: "STRIPE_KEY=pk_live_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E",
    },
    {
      name: "Stripe test key (sk_test_)",
      input: "sk_test_9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3E",
    },
    {
      name: "generic sk- without OpenAI/Anthropic marker",
      input: fakeSecret("sk-", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh"),
    },
    {
      name: "placeholder env assignment",
      input: "GITHUB_TOKEN=your_github_token_here_please_replace",
    },
    {
      name: "40-char lowercase git commit SHA in env var",
      input: "CLOUDFLARE_API_TOKEN=e3b0c44298fc1c149afbf4c8996fb92427ae41e4",
    },
    {
      name: "UUID in env assignment",
      input: "SERVICE_API_KEY=550e8400-e29b-41d4-a716-446655440000",
    },
    {
      name: "PEM public key block (not private)",
      input: [
        "-----BEGIN PUBLIC KEY-----",
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7VJTUt9Us8cKjMzEfYyj",
        "-----END PUBLIC KEY-----",
      ].join("\n"),
    },
    {
      name: "PEM placeholder private key",
      input:
        "-----BEGIN PRIVATE KEY-----\nYOUR_PRIVATE_KEY_PLACEHOLDER_HERE\n-----END PRIVATE KEY-----",
    },
    {
      name: "malformed Slack prefix",
      input: fakeSecret("xoxb-", "not-numeric-1234567890abcdefghij"),
    },
    {
      name: "short npm token",
      input: "npm_12345abcde",
    },
    {
      name: "base64 image data URL",
      input: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk",
    },
    {
      name: "already substituted Silan credential reference",
      input: "Use [cred:github-main] for deployment",
    },
    {
      name: "URL value in env assignment",
      input: "AUTH_TOKEN=https://example.com/oauth/callback?code=abc",
    },
    {
      name: "normal prose and code snippet",
      input: "Please run `vp test run` and check commit 96ee685 before deploying.",
    },
  ];

  it.each(nearMissCases)("ignores near-miss: $name", ({ input }) => {
    expect(detectHighConfidenceSecrets(input)).toEqual([]);
  });

  it("returns multiple non-overlapping matches in order and substitutes cleanly", () => {
    const gh = fakeSecret("ghp_", "9Kq3Lm8Np2Qr5St7Uv1Wx4Yz6Ab0Cd3Ef8Gh");
    const aws = fakeSecret("AKIA", "7K2M9Q4P8R3T6V1W");
    const draft = `Deploy with ${gh} and ${aws} please.`;
    const matches = detectHighConfidenceSecrets(draft);
    expect(matches).toHaveLength(2);
    expect(matches[0]!.kind).toBe("github");
    expect(matches[1]!.kind).toBe("aws");

    const ref = formatCredentialReference({ slug: "github-main" });
    expect(ref).toBe("[cred:github-main]");
    const nextDraft = substituteDetectedSecret(draft, matches[0]!, ref);
    expect(nextDraft).toBe(`Deploy with [cred:github-main] and ${aws} please.`);
    expect(nextDraft).not.toContain(gh);
  });
});
