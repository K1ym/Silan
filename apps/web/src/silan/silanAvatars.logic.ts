import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";

import composerManifest from "../../../../assets/silan/avatar-composer/manifest.json";
import avatarManifest from "../../../../assets/silan/avatars/manifest.json";

export type SilanAvatarSize = "sm" | "lg";
export type SilanAvatarRingState = "idle" | "think" | "work" | "wait" | "err";

type AvatarManifestEntry = (typeof avatarManifest.avatars)[number];
type ComposerSlotKey = "b" | "c" | "h" | "f" | "g";
type ComposerSlots = Readonly<Record<ComposerSlotKey, string>>;

const STATIC_AVATAR_BY_ID: ReadonlyMap<string, AvatarManifestEntry> = new Map(
  avatarManifest.avatars.map((entry) => [entry.id, entry]),
);

const BUILTIN_AVATARS: ReadonlyArray<AvatarManifestEntry> = avatarManifest.avatars.filter(
  (entry) => entry.kind === "builtin",
);

const POOL_AVATARS: ReadonlyArray<AvatarManifestEntry> = avatarManifest.avatars.filter(
  (entry) => entry.kind === "pool",
);

const COMPOSER_SEED_REGEX = new RegExp(composerManifest.seedRegex);

const SORTED_Z_ORDER = [...composerManifest.zOrder].sort((left, right) => left.z - right.z);

const TALL_BACK_HAIR_SET: ReadonlySet<string> = new Set(composerManifest.crop.tallBackHairIds);

const VALID_SLOT_IDS: Readonly<Record<ComposerSlotKey, ReadonlySet<string>>> = {
  b: new Set(composerManifest.catalog.b.map((item) => item.id)),
  c: new Set(composerManifest.catalog.c.map((item) => item.id)),
  h: new Set(composerManifest.catalog.h.map((item) => item.id)),
  f: new Set(composerManifest.catalog.f.map((item) => item.id)),
  g: new Set(composerManifest.catalog.g.map((item) => item.id)),
};

const ROLE_PATTERNS_BY_ID: ReadonlyMap<string, RegExp> = new Map([
  ["tr", /翻译|多语言|国际化|本地化|\b(?:translat\w*|i18n|l10n|locale\w*)\b/iu],
  ["sec", /安全|漏洞|审计|鉴权|秘书|\b(?:sec|security|vuln\w*|audit\w*|auth)\b/iu],
  ["qa", /测试|质检|审查|检视|验证|\b(?:qa|test\w*|review\w*|verif\w*)\b/iu],
  ["des", /设计|交互|视觉|样式|前端|\b(?:ui|ux|design\w*|visual|css|frontend)\b/iu],
  [
    "doc",
    /文档|写作|文案|笔记|整理|校对|\b(?:doc|docs|documentation|readme|writer|copy|proof\w*)\b/iu,
  ],
  ["ops", /运维|部署|发布|构建|基础设施|\b(?:ops|devops|deploy\w*|infra|release|ci|cd)\b/iu],
  ["res", /调研|研究|分析|检索|搜索|\b(?:res|research\w*|analy\w*|investigat\w*|search)\b/iu],
  [
    "eng",
    /工程|研发|开发|后端|全栈|重构|代码|迁移|\b(?:eng|engineer\w*|backend|fullstack|dev|code|refactor\w*|migrat\w*)\b/iu,
  ],
]);

function hashString(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function evaluateClause(clause: string, slots: ComposerSlots): boolean {
  const trimmed = clause.trim();
  if (trimmed === "always") return true;
  const notEqMatch = /^([bchfg])\s*!==\s*'([^']+)'$/u.exec(trimmed);
  if (notEqMatch) {
    const slotKey = notEqMatch[1] as ComposerSlotKey;
    return slots[slotKey] !== notEqMatch[2];
  }
  const eqMatch = /^([bchfg])\s*===\s*'([^']+)'$/u.exec(trimmed);
  if (eqMatch) {
    const slotKey = eqMatch[1] as ComposerSlotKey;
    return slots[slotKey] === eqMatch[2];
  }
  return false;
}

function evaluateWhenExpression(expression: string, slots: ComposerSlots): boolean {
  if (expression === "always") return true;
  return expression
    .split("||")
    .some((orGroup) => orGroup.split("&&").every((andClause) => evaluateClause(andClause, slots)));
}

function interpolateSpritePath(template: string, slots: ComposerSlots): string {
  const filename = template.replace(
    /\{([bchfg])\}/gu,
    (_match, key: ComposerSlotKey) => slots[key],
  );
  return `${composerManifest.spriteDir}/${filename}`;
}

function enforceComposerInvariants(raw: ComposerSlots): ComposerSlots {
  let { b, h } = raw;
  const { forbidTallBunWithHat, forbidBald } = composerManifest.invariants;

  if (forbidTallBunWithHat.when.h.includes(h) && forbidTallBunWithHat.forbidB.includes(b)) {
    b = forbidTallBunWithHat.fallbackB;
  }

  if (forbidBald.when.b.includes(b) && forbidBald.forbidH.includes(h)) {
    h = forbidBald.fallbackH;
  }

  return { ...raw, b, h };
}

export function parseSilanComposerSeed(seed: string): ComposerSlots | null {
  const trimmed = seed.trim();
  if (!trimmed.startsWith(composerManifest.seedPrefix)) return null;

  const regexMatch = COMPOSER_SEED_REGEX.exec(trimmed);
  const parts = regexMatch
    ? ([regexMatch[1]!, regexMatch[2]!, regexMatch[3]!, regexMatch[4]!, regexMatch[5]!] as const)
    : (() => {
        const body = trimmed.slice(composerManifest.seedPrefix.length).split("-");
        return body.length === 5
          ? (body as unknown as readonly [string, string, string, string, string])
          : null;
      })();
  if (!parts) return null;

  const [b, c, h, f, g] = parts;
  if (
    !VALID_SLOT_IDS.b.has(b) ||
    !VALID_SLOT_IDS.c.has(c) ||
    !VALID_SLOT_IDS.h.has(h) ||
    !VALID_SLOT_IDS.f.has(f) ||
    !VALID_SLOT_IDS.g.has(g)
  ) {
    return null;
  }

  return enforceComposerInvariants({ b, c, h, f, g });
}

export type SilanResolvedAvatarPortrait =
  | {
      readonly kind: "static";
      readonly avatarId: string;
      readonly relativePath: string;
      readonly background: string;
    }
  | {
      readonly kind: "composer";
      readonly seed: string;
      readonly slots: ComposerSlots;
      readonly background: string;
      readonly canvasWidth: number;
      readonly canvasHeight: number;
      readonly viewBox: {
        readonly x: number;
        readonly y: number;
        readonly side: number;
      };
      readonly layerRelativePaths: ReadonlyArray<string>;
    };

function matchBuiltinAvatarFromText(text: string): AvatarManifestEntry | undefined {
  const lower = text.toLowerCase();
  for (const entry of BUILTIN_AVATARS) {
    if (
      (entry.labelZh && text.includes(entry.labelZh)) ||
      (entry.labelEn && lower.includes(entry.labelEn.toLowerCase()))
    ) {
      return entry;
    }
  }
  for (const entry of BUILTIN_AVATARS) {
    const pattern = ROLE_PATTERNS_BY_ID.get(entry.id);
    if (pattern?.test(text)) return entry;
  }
  return undefined;
}

export function resolveSilanAvatarPortrait(
  input: SilanCompanionAvatarInput | string,
  size: SilanAvatarSize = "sm",
): SilanResolvedAvatarPortrait {
  const normalized: SilanCompanionAvatarInput = typeof input === "string" ? { seed: input } : input;
  const seed = normalized.seed?.trim();

  if (seed) {
    const composedSlots = parseSilanComposerSeed(seed);
    if (composedSlots) {
      const sizeCrop = composerManifest.crop[size];
      const isTall = TALL_BACK_HAIR_SET.has(composedSlots.b);
      const layerRelativePaths: string[] = [];
      for (const layer of SORTED_Z_ORDER) {
        if (evaluateWhenExpression(layer.when, composedSlots)) {
          layerRelativePaths.push(interpolateSpritePath(layer.sprite, composedSlots));
        }
      }
      const canonicalSeed = `${composerManifest.seedPrefix}${composedSlots.b}-${composedSlots.c}-${composedSlots.h}-${composedSlots.f}-${composedSlots.g}`;
      return {
        kind: "composer",
        seed: canonicalSeed,
        slots: composedSlots,
        background: composerManifest.crop.background,
        canvasWidth: composerManifest.canvas.width,
        canvasHeight: composerManifest.canvas.height,
        viewBox: {
          x: sizeCrop.sourceX,
          y: isTall ? sizeCrop.sourceYTall : sizeCrop.sourceY,
          side: sizeCrop.sourceSide,
        },
        layerRelativePaths,
      };
    }

    const directAvatar = STATIC_AVATAR_BY_ID.get(seed);
    if (directAvatar) {
      return {
        kind: "static",
        avatarId: directAvatar.id,
        relativePath: directAvatar[size],
        background: avatarManifest.palette.paper,
      };
    }
  }

  const text = `${normalized.title ?? ""} ${normalized.summary ?? ""}`.trim();
  if (text.length > 0) {
    const matchedBuiltin = matchBuiltinAvatarFromText(text);
    if (matchedBuiltin) {
      return {
        kind: "static",
        avatarId: matchedBuiltin.id,
        relativePath: matchedBuiltin[size],
        background: avatarManifest.palette.paper,
      };
    }
  }

  const defaultBuiltin = BUILTIN_AVATARS[0] ?? avatarManifest.avatars[0]!;
  if (normalized.runnerInstanceId) {
    return {
      kind: "static",
      avatarId: defaultBuiltin.id,
      relativePath: defaultBuiltin[size],
      background: avatarManifest.palette.paper,
    };
  }

  const fallbackKey = seed || text;
  if (fallbackKey.length > 0 && POOL_AVATARS.length > 0) {
    const picked = POOL_AVATARS[hashString(fallbackKey) % POOL_AVATARS.length]!;
    return {
      kind: "static",
      avatarId: picked.id,
      relativePath: picked[size],
      background: avatarManifest.palette.paper,
    };
  }

  return {
    kind: "static",
    avatarId: defaultBuiltin.id,
    relativePath: defaultBuiltin[size],
    background: avatarManifest.palette.paper,
  };
}

export interface SilanResolvedAvatarRing {
  readonly diameter: number;
  readonly strokeWidth: number;
  readonly ringRadius: number;
  readonly hairlineRadius: number;
  readonly offsetPx: number;
  readonly orbitSeconds: number;
  readonly hasActiveRing: boolean;
  readonly hasOffsetRing: boolean;
  readonly cssVariables: Readonly<Record<string, string>>;
}

export function resolveSilanAvatarRing(
  state: SilanAvatarRingState,
  size: SilanAvatarSize = "sm",
  diameterPx?: number,
): SilanResolvedAvatarRing {
  const geom = avatarManifest.ringGeometry[size];
  const diameter = diameterPx !== undefined && diameterPx > 0 ? diameterPx : geom.diameter;
  const scale = diameter / geom.diameter;
  const strokeWidth = Number((geom.strokeWidth * scale).toFixed(3));
  const gap = geom.gap * scale;
  const { ringsLight, ringsDark, paper } = avatarManifest.palette;

  const mainLightByState: Record<SilanAvatarRingState, string> = {
    idle: ringsLight.hairline,
    think: ringsLight.thinking,
    work: ringsLight.workingMain,
    wait: ringsLight.needsYou,
    err: ringsLight.failedMain,
  };
  const mainDarkByState: Record<SilanAvatarRingState, string> = {
    idle: ringsDark.hairline,
    think: ringsDark.thinking,
    work: ringsDark.workingMain,
    wait: ringsDark.needsYou,
    err: ringsDark.failedMain,
  };

  const offsetLight =
    state === "work"
      ? ringsLight.workingOffset
      : state === "err"
        ? ringsLight.failedOffset
        : "transparent";
  const offsetDark =
    state === "work"
      ? ringsDark.workingOffset
      : state === "err"
        ? ringsDark.failedOffset
        : "transparent";

  return {
    diameter,
    strokeWidth,
    ringRadius: Number((diameter / 2 + gap + strokeWidth / 2).toFixed(3)),
    hairlineRadius: (diameter - 1) / 2,
    offsetPx: Number((diameter * geom.offsetRatio).toFixed(3)),
    orbitSeconds: avatarManifest.ringGeometry.orbitSeconds,
    hasActiveRing: state !== "idle",
    hasOffsetRing: state === "work" || state === "err",
    cssVariables: {
      "--silan-av-paper": paper,
      "--silan-av-hairline-light": ringsLight.hairline,
      "--silan-av-hairline-dark": ringsDark.hairline,
      "--silan-av-main-light": mainLightByState[state],
      "--silan-av-main-dark": mainDarkByState[state],
      "--silan-av-offset-light": offsetLight,
      "--silan-av-offset-dark": offsetDark,
    },
  };
}
