import { isWellFormedUnicode } from "@t3tools/contracts/silan/domain";
import { MAX_SILAN_NOTE_SVG_BYTES } from "@t3tools/contracts/silan/notes";

const utf8Encoder = new TextEncoder();

const CANONICAL_SVG_TAGS: ReadonlyMap<string, string> = new Map(
  (
    "svg g defs symbol use title desc clipPath mask pattern marker style " +
    "path rect circle ellipse line polyline polygon text tspan textPath " +
    "linearGradient radialGradient stop filter feGaussianBlur feDropShadow feOffset " +
    "feBlend feColorMatrix feComponentTransfer feFuncR feFuncG feFuncB feFuncA " +
    "feComposite feFlood feMerge feMergeNode feMorphology feTurbulence feDisplacementMap " +
    "feSpecularLighting feDiffuseLighting fePointLight feDistantLight feSpotLight feTile"
  )
    .split(" ")
    .map((tag) => [tag.toLowerCase(), tag]),
);

const HREF_ALLOWED_TAGS = new Set([
  "use",
  "lineargradient",
  "radialgradient",
  "pattern",
  "textpath",
]);

const ALLOWED_SVG_ATTRS = new Set(
  (
    "id class xmlns xmlns:xlink viewbox width height x y x1 y1 x2 y2 cx cy r rx ry dx dy d points " +
    "fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin " +
    "stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit opacity " +
    "transform transform-origin style font-family font-size font-weight font-style " +
    "letter-spacing word-spacing text-anchor dominant-baseline alignment-baseline baseline-shift " +
    "text-decoration writing-mode direction clip-path clip-rule mask filter " +
    "marker-start marker-mid marker-end markerwidth markerheight markerunits refx refy orient " +
    "offset stop-color stop-opacity gradientunits gradienttransform spreadmethod fx fy fr " +
    "patternunits patterncontentunits patterntransform preserveaspectratio overflow display " +
    "visibility color vector-effect paint-order shape-rendering text-rendering role aria-label " +
    "aria-hidden href xlink:href startoffset method spacing lengthadjust textlength in in2 result " +
    "stddeviation mode operator k1 k2 k3 k4 values type flood-color flood-opacity filterunits " +
    "primitiveunits color-interpolation-filters radius scale basefrequency numoctaves seed " +
    "surfacescale specularconstant specularexponent diffuseconstant azimuth elevation z edgemode " +
    "slope intercept amplitude exponent tablevalues version"
  ).split(" "),
);

const CANONICAL_ATTR_CASE: ReadonlyMap<string, string> = new Map(
  (
    "viewBox markerWidth markerHeight markerUnits refX refY gradientUnits gradientTransform " +
    "spreadMethod patternUnits patternContentUnits patternTransform preserveAspectRatio " +
    "startOffset lengthAdjust textLength stdDeviation filterUnits primitiveUnits baseFrequency " +
    "numOctaves surfaceScale specularConstant specularExponent diffuseConstant edgeMode tableValues"
  )
    .split(" ")
    .map((attr) => [attr.toLowerCase(), attr]),
);

const LOCAL_FRAGMENT_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const SAFE_DATA_ATTR_RE = /^data-[a-z0-9-]+$/;
const DANGEROUS_VALUE_RE =
  /(?:javascript|vbscript|data)\s*:|expression\s*\(|@import|behavior\s*:|-moz-binding/i;
const CSS_URL_RE = /url\s*\(([^)]*)\)/gi;
const XML_ENTITY_RE = /&(?:#x([0-9a-f]+)|#([0-9]+)|(lt|gt|amp|quot|apos));/gi;

function decodeXmlEntities(raw: string): string {
  return raw.replace(XML_ENTITY_RE, (full, hex, dec, named) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    switch (named?.toLowerCase()) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "amp":
        return "&";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return full;
    }
  });
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function validateCssOrAttrUrls(decoded: string): boolean {
  const collapsed = decoded.replace(/[\u0000-\u0020]+/g, "");
  if (DANGEROUS_VALUE_RE.test(decoded) || DANGEROUS_VALUE_RE.test(collapsed)) return false;
  CSS_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSS_URL_RE.exec(decoded)) !== null) {
    const inner = (match[1] ?? "")
      .trim()
      .replace(/^['"]|['"]$/g, "")
      .trim();
    if (!LOCAL_FRAGMENT_RE.test(inner)) return false;
  }
  return true;
}

function parseSvgLength(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*$/i.exec(raw);
  if (!match) return undefined;
  const value = Number.parseFloat(match[1]!);
  return Number.isFinite(value) && value > 0 && value <= 10_000 ? value : undefined;
}

function parseViewBoxDimensions(
  raw: string | undefined,
): { readonly width: number; readonly height: number } | undefined {
  if (!raw) return undefined;
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  const [, , width, height] = parts;
  if (width! <= 0 || height! <= 0 || width! > 10_000 || height! > 10_000) return undefined;
  return { width: width!, height: height! };
}

type SanitizedNoteSvgResult =
  | {
      readonly ok: true;
      readonly svg: string;
      readonly bytes: Uint8Array;
      readonly width?: number | undefined;
      readonly height?: number | undefined;
    }
  | { readonly ok: false; readonly reason: string };

export function sanitizeNoteSvg(rawSvg: string): SanitizedNoteSvgResult {
  if (!isWellFormedUnicode(rawSvg)) return { ok: false, reason: "invalidUnicode" };
  const rawBytes = utf8Encoder.encode(rawSvg);
  if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_SILAN_NOTE_SVG_BYTES) {
    return { ok: false, reason: "svgSizeOutOfRange" };
  }

  let source = rawSvg.trim();
  if (source.startsWith("<?xml")) {
    const declEnd = source.indexOf("?>");
    if (declEnd < 0) return { ok: false, reason: "malformedXmlDeclaration" };
    source = source.slice(declEnd + 2).trim();
  }
  source = source.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (/<!(?:doctype|entity|\[cdata\[)/i.test(source) || source.includes("<?")) {
    return { ok: false, reason: "forbiddenXmlDirective" };
  }
  if (!source.startsWith("<")) return { ok: false, reason: "missingSvgRoot" };

  const stack: string[] = [];
  const out: string[] = [];
  let rootSeen = false;
  let rootClosed = false;
  let usesXlink = false;
  let rootWidthAttr: string | undefined;
  let rootHeightAttr: string | undefined;
  let rootViewBoxAttr: string | undefined;
  let rootOutIndex = -1;
  let pos = 0;

  while (pos < source.length) {
    if (rootClosed) {
      if (source.slice(pos).trim().length > 0) {
        return { ok: false, reason: "trailingContentAfterSvg" };
      }
      break;
    }
    if (stack.at(-1) === "style") {
      const closeIndex = source.slice(pos).search(/<\/\s*style\s*>/i);
      if (closeIndex < 0) return { ok: false, reason: "unclosedStyleTag" };
      const css = source.slice(pos, pos + closeIndex);
      if (css.includes("<") || css.includes(">") || !validateCssOrAttrUrls(css)) {
        return { ok: false, reason: "unsafeStyleContent" };
      }
      out.push(css);
      pos += closeIndex;
    }

    if (source[pos] !== "<") {
      const nextTag = source.indexOf("<", pos);
      const textChunk = nextTag < 0 ? source.slice(pos) : source.slice(pos, nextTag);
      if (!rootSeen) {
        if (textChunk.trim().length > 0) return { ok: false, reason: "leadingContentBeforeSvg" };
      } else {
        out.push(escapeXmlText(decodeXmlEntities(textChunk)));
      }
      pos = nextTag < 0 ? source.length : nextTag;
      continue;
    }

    if (source[pos + 1] === "/") {
      const closeEnd = source.indexOf(">", pos + 2);
      if (closeEnd < 0) return { ok: false, reason: "unterminatedClosingTag" };
      const rawName = source.slice(pos + 2, closeEnd).trim();
      const canonical = CANONICAL_SVG_TAGS.get(rawName.toLowerCase());
      const expected = stack.pop();
      if (!canonical || canonical !== expected) {
        return { ok: false, reason: "mismatchedClosingTag" };
      }
      out.push(`</${canonical}>`);
      if (stack.length === 0) rootClosed = true;
      pos = closeEnd + 1;
      continue;
    }

    pos += 1;
    const nameMatch = /^[A-Za-z][A-Za-z0-9:_-]*/.exec(source.slice(pos));
    if (!nameMatch) return { ok: false, reason: "invalidTagName" };
    const rawTag = nameMatch[0];
    const lowerTag = rawTag.toLowerCase();
    const canonicalTag = CANONICAL_SVG_TAGS.get(lowerTag);
    if (!canonicalTag) return { ok: false, reason: `forbiddenTag:${rawTag}` };
    if (!rootSeen) {
      if (canonicalTag !== "svg") return { ok: false, reason: "rootMustBeSvg" };
      rootSeen = true;
    } else if (stack.length >= 48) {
      return { ok: false, reason: "nestingTooDeep" };
    }
    pos += rawTag.length;

    const attrs: Array<readonly [string, string]> = [];
    const seenAttrs = new Set<string>();
    let selfClosing = false;

    while (pos < source.length) {
      while (pos < source.length && /\s/.test(source[pos]!)) pos += 1;
      if (source[pos] === ">") {
        pos += 1;
        break;
      }
      if (source[pos] === "/" && source[pos + 1] === ">") {
        selfClosing = true;
        pos += 2;
        break;
      }
      const attrMatch = /^[A-Za-z][A-Za-z0-9:_-]*/.exec(source.slice(pos));
      if (!attrMatch) return { ok: false, reason: "malformedAttribute" };
      const rawAttr = attrMatch[0];
      const lowerAttr = rawAttr.toLowerCase();
      if (lowerAttr.startsWith("on")) return { ok: false, reason: `forbiddenEvent:${rawAttr}` };
      if (!ALLOWED_SVG_ATTRS.has(lowerAttr) && !SAFE_DATA_ATTR_RE.test(lowerAttr)) {
        return { ok: false, reason: `forbiddenAttribute:${rawAttr}` };
      }
      if (seenAttrs.has(lowerAttr)) return { ok: false, reason: `duplicateAttribute:${rawAttr}` };
      seenAttrs.add(lowerAttr);
      pos += rawAttr.length;

      while (pos < source.length && /\s/.test(source[pos]!)) pos += 1;
      if (source[pos] !== "=") return { ok: false, reason: "missingAttributeValue" };
      pos += 1;
      while (pos < source.length && /\s/.test(source[pos]!)) pos += 1;
      const quote = source[pos];
      if (quote !== '"' && quote !== "'") return { ok: false, reason: "unquotedAttributeValue" };
      pos += 1;
      const valueEnd = source.indexOf(quote, pos);
      if (valueEnd < 0) return { ok: false, reason: "unterminatedAttributeValue" };
      const decodedValue = decodeXmlEntities(source.slice(pos, valueEnd));
      pos = valueEnd + 1;

      if (lowerAttr === "href" || lowerAttr === "xlink:href") {
        if (!HREF_ALLOWED_TAGS.has(lowerTag)) {
          return { ok: false, reason: `forbiddenHrefOn:${canonicalTag}` };
        }
        if (!LOCAL_FRAGMENT_RE.test(decodedValue.trim())) {
          return { ok: false, reason: "forbiddenExternalHref" };
        }
        if (lowerAttr === "xlink:href") usesXlink = true;
      } else if (lowerAttr === "xmlns") {
        if (canonicalTag !== "svg" || decodedValue.trim() !== "http://www.w3.org/2000/svg") {
          return { ok: false, reason: "invalidXmlns" };
        }
      } else if (lowerAttr === "xmlns:xlink") {
        if (canonicalTag !== "svg" || decodedValue.trim() !== "http://www.w3.org/1999/xlink") {
          return { ok: false, reason: "invalidXlinkXmlns" };
        }
      } else if (!validateCssOrAttrUrls(decodedValue)) {
        return { ok: false, reason: `unsafeAttributeValue:${rawAttr}` };
      }

      const canonicalAttr = CANONICAL_ATTR_CASE.get(lowerAttr) ?? lowerAttr;
      if (canonicalTag === "svg" && stack.length === 0) {
        if (lowerAttr === "width") rootWidthAttr = decodedValue;
        else if (lowerAttr === "height") rootHeightAttr = decodedValue;
        else if (lowerAttr === "viewbox") rootViewBoxAttr = decodedValue;
      }
      attrs.push([canonicalAttr, decodedValue]);
    }

    if (canonicalTag === "svg" && stack.length === 0) {
      if (!seenAttrs.has("xmlns")) attrs.unshift(["xmlns", "http://www.w3.org/2000/svg"]);
      rootOutIndex = out.length;
    }
    const serializedAttrs = attrs.map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`).join("");
    out.push(`<${canonicalTag}${serializedAttrs}${selfClosing ? "/>" : ">"}`);
    if (selfClosing) {
      if (stack.length === 0) rootClosed = true;
    } else {
      stack.push(canonicalTag);
    }
  }

  if (!rootSeen || !rootClosed || stack.length > 0) {
    return { ok: false, reason: "unclosedSvgElement" };
  }
  if (usesXlink && rootOutIndex >= 0 && !out[rootOutIndex]!.includes("xmlns:xlink=")) {
    out[rootOutIndex] = out[rootOutIndex]!.replace(
      "<svg",
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink"',
    );
  }

  const sanitized = out.join("");
  const sanitizedBytes = utf8Encoder.encode(sanitized);
  if (sanitizedBytes.byteLength > MAX_SILAN_NOTE_SVG_BYTES) {
    return { ok: false, reason: "svgSizeOutOfRange" };
  }

  const vb = parseViewBoxDimensions(rootViewBoxAttr);
  let width = parseSvgLength(rootWidthAttr);
  let height = parseSvgLength(rootHeightAttr);
  if (width === undefined && height === undefined && vb) {
    width = vb.width;
    height = vb.height;
  } else if (width !== undefined && height === undefined && vb) {
    height = (width * vb.height) / vb.width;
  } else if (height !== undefined && width === undefined && vb) {
    width = (height * vb.width) / vb.height;
  }
  const finalWidth = width !== undefined ? Math.max(1, Math.round(width)) : undefined;
  const finalHeight = height !== undefined ? Math.max(1, Math.round(height)) : undefined;
  return {
    ok: true,
    svg: sanitized,
    bytes: sanitizedBytes,
    ...(finalWidth !== undefined && finalHeight !== undefined
      ? { width: finalWidth, height: finalHeight }
      : {}),
  };
}
