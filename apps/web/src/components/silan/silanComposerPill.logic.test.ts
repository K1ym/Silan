import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  SILAN_FILE_MAX_BYTES,
  SILAN_IMAGE_MAX_SINGLE_BYTES,
  applyComposerEffortSelection,
  applyComposerModelSelection,
  buildSilanComposerModelChoices,
  buildSilanRunRequestOverrides,
  classifySilanAttachmentFile,
  findFallbackVisionModel,
  formatComposerFileSize,
  hasBlockingComposerAttachments,
  isKnownNonVisionSilanModel,
  isSilanComposerExpanded,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  shouldSubmitSilanComposerKeyDown,
  supportedSilanEffortLevels,
} from "./silanComposerPill.logic";

const savedGemini = {
  protocol: "chatCompletions" as const,
  baseUrl: "https://openrouter.ai/api/v1",
  model: "google/gemini-2.5-pro",
  models: ["deepseek/deepseek-chat", "openai/gpt-4o", "google/gemini-2.5-pro"],
  apiKey: "••••",
  reasoningEffort: "medium" as const,
};

describe("silanComposerPill logic", () => {
  it("keeps empty composer collapsed as a 56px pill and expands on text, attachment, or mentions", () => {
    expect(isSilanComposerExpanded({ text: "", hasAttachments: false })).toBe(false);
    expect(isSilanComposerExpanded({ text: "h", hasAttachments: false })).toBe(true);
    expect(isSilanComposerExpanded({ text: "", hasAttachments: true })).toBe(true);
    expect(isSilanComposerExpanded({ text: "", hasAttachments: false, hasMentions: true })).toBe(
      true,
    );
  });

  it("hides effort levels for non-thinking models, builds W-18 run overrides, and resets once scope", () => {
    const choices = buildSilanComposerModelChoices(savedGemini);
    expect(choices.map((c) => c.id)).toEqual([
      "google/gemini-2.5-pro",
      "deepseek/deepseek-chat",
      "openai/gpt-4o",
    ]);
    expect(supportedSilanEffortLevels("openai/gpt-4o")).toEqual([]);
    expect(supportedSilanEffortLevels("deepseek/deepseek-chat")).toEqual([]);
    expect(supportedSilanEffortLevels("custom/mystery-thinking-v1")).toEqual([]);
    expect(supportedSilanEffortLevels("google/gemini-2.5-pro")).toEqual([
      "none",
      "low",
      "medium",
      "high",
    ]);

    // Default model + default effort omits both overrides so server inherits global settings.
    const defaultResolved = resolveEffectiveComposerSelection({
      state: INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      savedModel: savedGemini,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({ selection: defaultResolved, savedModel: savedGemini }),
    ).toEqual({});

    // Switching to a non-thinking model sends `reasoningEffort: null` so global effort is omitted upstream.
    let state = applyComposerEffortSelection(INITIAL_SILAN_COMPOSER_OVERRIDE_STATE, "high", "once");
    state = applyComposerModelSelection(state, "deepseek/deepseek-chat", "topic");
    const resolved = resolveEffectiveComposerSelection({
      state,
      savedModel: savedGemini,
      choices,
    });
    expect(resolved.activeModelId).toBe("deepseek/deepseek-chat");
    expect(resolved.supportedEfforts).toEqual([]);
    expect(resolved.activeEffort).toBe("default");
    expect(buildSilanRunRequestOverrides({ selection: resolved, savedModel: savedGemini })).toEqual(
      {
        model: "deepseek/deepseek-chat",
        reasoningEffort: null,
      },
    );
    expect(findFallbackVisionModel(choices, resolved.activeModelId)?.id).toBe(
      "google/gemini-2.5-pro",
    );

    // Explicit once effort on default model sends only `reasoningEffort` and clears after send.
    const onceHigh = applyComposerEffortSelection(
      INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
      "high",
      "once",
    );
    const onceResolved = resolveEffectiveComposerSelection({
      state: onceHigh,
      savedModel: savedGemini,
      choices,
    });
    expect(
      buildSilanRunRequestOverrides({ selection: onceResolved, savedModel: savedGemini }),
    ).toEqual({
      reasoningEffort: "high",
    });

    const afterSend = resetOnceComposerOverrides(onceHigh);
    expect(afterSend.onceEffort).toBeNull();
    expect(afterSend.topicEffort).toBe("default");
  });

  it("classifies image and document attachments against W-20 limits, checks conservative vision guard, and detects blocking states", () => {
    expect(
      classifySilanAttachmentFile({ name: "notes.md", type: "text/markdown", size: 1200 }),
    ).toEqual({
      kind: "document",
      mimeType: "text/markdown",
      extension: "MD",
      maxBytes: SILAN_FILE_MAX_BYTES,
      oversize: false,
      supportedImageMime: true,
    });
    expect(
      classifySilanAttachmentFile({
        name: "huge.pdf",
        type: "application/pdf",
        size: SILAN_FILE_MAX_BYTES + 1,
      }).oversize,
    ).toBe(true);
    expect(
      classifySilanAttachmentFile({
        name: "screen.png",
        type: "image/png",
        size: SILAN_IMAGE_MAX_SINGLE_BYTES + 1,
      }),
    ).toMatchObject({ kind: "image", oversize: true, maxBytes: SILAN_IMAGE_MAX_SINGLE_BYTES });

    expect(isKnownNonVisionSilanModel("deepseek/deepseek-chat")).toBe(true);
    expect(isKnownNonVisionSilanModel("qwen3:8b")).toBe(true);
    expect(isKnownNonVisionSilanModel("google/gemini-2.5-pro")).toBe(false);
    expect(isKnownNonVisionSilanModel("custom/my-private-model")).toBe(false);

    expect(hasBlockingComposerAttachments([{ status: "ready" }])).toBe(false);
    expect(hasBlockingComposerAttachments([{ status: "ready" }, { status: "uploading" }])).toBe(
      true,
    );
    expect(hasBlockingComposerAttachments([{ status: "failed" }])).toBe(true);
    expect(hasBlockingComposerAttachments([{ status: "oversize" }])).toBe(true);
    expect(formatComposerFileSize(2_516_582)).toBe("2.4 MB");
    expect(formatComposerFileSize(32_768)).toBe("32 KB");

    const baseKey = {
      key: "Enter",
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      platform: "Linux x86_64",
    };
    expect(
      shouldSubmitSilanComposerKeyDown({ ...baseKey, sendShortcut: "enter", text: "hi" }),
    ).toBe(true);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        shiftKey: true,
        sendShortcut: "enter",
        text: "hi",
      }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({ ...baseKey, sendShortcut: "mod-enter", text: "hi" }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        ctrlKey: true,
        sendShortcut: "mod-enter",
        text: "hi",
      }),
    ).toBe(true);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        sendShortcut: "mod-enter-multiline",
        text: "line1\nline2",
      }),
    ).toBe(false);
    expect(
      shouldSubmitSilanComposerKeyDown({
        ...baseKey,
        metaKey: true,
        platform: "MacIntel",
        sendShortcut: "mod-enter-multiline",
        text: "line1\nline2",
      }),
    ).toBe(true);
  });
});
