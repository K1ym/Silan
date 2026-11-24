import { describe, expect, it } from "vite-plus/test";

import composerManifest from "../../../../assets/silan/avatar-composer/manifest.json";
import avatarManifest from "../../../../assets/silan/avatars/manifest.json";
import {
  parseSilanComposerSeed,
  resolveSilanAvatarPortrait,
  resolveSilanAvatarRing,
} from "./silanAvatars.logic";

describe("silanAvatars.logic", () => {
  it("resolves static avatars and deterministic pool fallbacks directly from avatars/manifest.json", () => {
    const firstAvatar = avatarManifest.avatars[0]!;
    const sm = resolveSilanAvatarPortrait({ seed: firstAvatar.id }, "sm");
    const lg = resolveSilanAvatarPortrait({ seed: firstAvatar.id }, "lg");

    expect(sm).toEqual({
      kind: "static",
      avatarId: firstAvatar.id,
      relativePath: firstAvatar.sm,
      background: avatarManifest.palette.paper,
    });
    expect(lg).toEqual({
      kind: "static",
      avatarId: firstAvatar.id,
      relativePath: firstAvatar.lg,
      background: avatarManifest.palette.paper,
    });

    const roleMatched = resolveSilanAvatarPortrait(
      { title: "Translation Reviewer", summary: "Check locale strings" },
      "sm",
    );
    expect(roleMatched.kind).toBe("static");
    if (roleMatched.kind === "static") {
      expect(roleMatched.avatarId).toBe("tr");
    }

    const poolIds = new Set(
      avatarManifest.avatars.filter((entry) => entry.kind === "pool").map((entry) => entry.id),
    );
    const fallbackA = resolveSilanAvatarPortrait({ seed: "custom-companion-alpha" }, "sm");
    const fallbackB = resolveSilanAvatarPortrait({ seed: "custom-companion-alpha" }, "sm");
    expect(fallbackA).toEqual(fallbackB);
    expect(fallbackA.kind).toBe("static");
    if (fallbackA.kind === "static") {
      expect(poolIds.has(fallbackA.avatarId)).toBe(true);
    }
  });

  it("parses mod: 5-layer composer seeds, evaluates zOrder layers, crops tall hair, and enforces invariants from avatar-composer/manifest.json", () => {
    // Tall back hair + open forehead (`b03` + `h00`) uses tall crop and `{b}-crown.webp`.
    const tallSeed = "mod:b03-c03-h00-f05-g05";
    const tallPortrait = resolveSilanAvatarPortrait(tallSeed, "sm");
    expect(tallPortrait).toEqual({
      kind: "composer",
      seed: tallSeed,
      slots: { b: "b03", c: "c03", h: "h00", f: "f05", g: "g05" },
      background: composerManifest.crop.background,
      canvasWidth: composerManifest.canvas.width,
      canvasHeight: composerManifest.canvas.height,
      viewBox: {
        x: composerManifest.crop.sm.sourceX,
        y: composerManifest.crop.sm.sourceYTall,
        side: composerManifest.crop.sm.sourceSide,
      },
      layerRelativePaths: [
        `${composerManifest.spriteDir}/b03.webp`,
        `${composerManifest.spriteDir}/f05.webp`,
        `${composerManifest.spriteDir}/c03.webp`,
        `${composerManifest.spriteDir}/f05-head.webp`,
        `${composerManifest.spriteDir}/b03-crown.webp`,
        `${composerManifest.spriteDir}/g05.webp`,
      ],
    });

    // Side braid (`b06`) includes `b06-front.webp` and standard non-tall crop.
    const braidPortrait = resolveSilanAvatarPortrait("mod:b06-c01-h03-f02-g00", "lg");
    expect(braidPortrait.kind).toBe("composer");
    if (braidPortrait.kind === "composer") {
      expect(braidPortrait.viewBox.y).toBe(composerManifest.crop.lg.sourceY);
      expect(braidPortrait.layerRelativePaths).toContain(
        `${composerManifest.spriteDir}/b06-front.webp`,
      );
      expect(braidPortrait.layerRelativePaths).not.toContain(
        `${composerManifest.spriteDir}/b06-crown.webp`,
      );
      expect(braidPortrait.layerRelativePaths).not.toContain(
        `${composerManifest.spriteDir}/g00.webp`,
      );
    }

    // Invariants: hat + tall bun falls back `b` first, then `forbidBald` stays valid since `h` is a hat;
    // bald (`b00` + `h00`) falls back `h` to `invariants.forbidBald.fallbackH`.
    expect(parseSilanComposerSeed("mod:b00-c01-h00-f01-g00")).toEqual({
      b: "b00",
      c: "c01",
      h: composerManifest.invariants.forbidBald.fallbackH,
      f: "f01",
      g: "g00",
    });
    expect(parseSilanComposerSeed("mod:b02-c07-h05-f04-g00")).toEqual({
      b: composerManifest.invariants.forbidTallBunWithHat.fallbackB,
      c: "c07",
      h: "h05",
      f: "f04",
      g: "g00",
    });
  });

  it("derives 5-state ring geometry and light/dark CSS variables directly from avatars/manifest.json", () => {
    const workSm = resolveSilanAvatarRing("work", "sm");
    const smGeom = avatarManifest.ringGeometry.sm;
    expect(workSm.diameter).toBe(smGeom.diameter);
    expect(workSm.strokeWidth).toBe(smGeom.strokeWidth);
    expect(workSm.ringRadius).toBe(smGeom.diameter / 2 + smGeom.gap + smGeom.strokeWidth / 2);
    expect(workSm.offsetPx).toBeCloseTo(smGeom.diameter * smGeom.offsetRatio, 3);
    expect(workSm.orbitSeconds).toBe(avatarManifest.ringGeometry.orbitSeconds);
    expect(workSm.hasActiveRing).toBe(true);
    expect(workSm.hasOffsetRing).toBe(true);
    expect(workSm.cssVariables["--silan-av-main-light"]).toBe(
      avatarManifest.palette.ringsLight.workingMain,
    );
    expect(workSm.cssVariables["--silan-av-offset-light"]).toBe(
      avatarManifest.palette.ringsLight.workingOffset,
    );
    expect(workSm.cssVariables["--silan-av-main-dark"]).toBe(
      avatarManifest.palette.ringsDark.workingMain,
    );
    expect(workSm.cssVariables["--silan-av-offset-dark"]).toBe(
      avatarManifest.palette.ringsDark.workingOffset,
    );

    const idleLg = resolveSilanAvatarRing("idle", "lg");
    expect(idleLg.diameter).toBe(avatarManifest.ringGeometry.lg.diameter);
    expect(idleLg.hasActiveRing).toBe(false);
    expect(idleLg.hasOffsetRing).toBe(false);
  });
});
