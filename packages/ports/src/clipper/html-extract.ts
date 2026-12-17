export interface ExtractedWebArticle {
  readonly title: string;
  readonly canonicalUrl: string;
  readonly markdown: string;
  readonly textContent: string;
  readonly excerpt: string;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
};

const RAW_SKIP_TAGS = new Set(["script", "style", "noscript", "template"]);
const CONTAINER_SKIP_TAGS = new Set(["nav", "header", "footer", "aside", "svg", "iframe"]);
const HEADING_LEVELS: Readonly<Record<string, number>> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const BLOCK_BREAK_TAGS = new Set(["p", "div", "section", "tr", "table", "ul", "ol", "dl", "dt", "dd", "article", "main"]);

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,10});/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

/** Extracts an HTML attribute value from a single bounded tag slice in linear time. */
function readTagAttr(tagBody: string, attrName: string): string | null {
  const lower = tagBody.toLowerCase();
  const target = attrName.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(target, pos);
    if (idx === -1) return null;
    const prev = idx > 0 ? lower[idx - 1] : " ";
    const afterName = idx + target.length;
    if (!/[\s/]/.test(prev)) {
      pos = afterName;
      continue;
    }
    let eq = afterName;
    while (eq < lower.length && /\s/.test(lower[eq])) eq++;
    if (lower[eq] !== "=") {
      pos = afterName;
      continue;
    }
    let valStart = eq + 1;
    while (valStart < tagBody.length && /\s/.test(tagBody[valStart])) valStart++;
    if (valStart >= tagBody.length) return null;
    const quote = tagBody[valStart];
    if (quote === '"' || quote === "'") {
      const end = tagBody.indexOf(quote, valStart + 1);
      return end === -1 ? null : tagBody.slice(valStart + 1, end);
    }
    let valEnd = valStart;
    while (valEnd < tagBody.length && !/[\s/>]/.test(tagBody[valEnd])) valEnd++;
    return tagBody.slice(valStart, valEnd);
  }
  return null;
}

function findTagClose(html: string, openIdx: number): number {
  let quote: string | null = null;
  for (let i = openIdx + 1; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

interface ParsedTag {
  readonly name: string;
  readonly isClosing: boolean;
  readonly isSelfClosing: boolean;
  readonly attrSlice: string;
}

function parseTagContent(inner: string): ParsedTag | null {
  let start = 0;
  while (start < inner.length && /\s/.test(inner[start])) start++;
  if (start >= inner.length) return null;
  const isClosing = inner[start] === "/";
  if (isClosing) {
    start++;
    while (start < inner.length && /\s/.test(inner[start])) start++;
  }
  let nameEnd = start;
  while (nameEnd < inner.length && /[A-Za-z0-9:-]/.test(inner[nameEnd])) nameEnd++;
  if (nameEnd === start) return null;
  const name = inner.slice(start, nameEnd).toLowerCase();
  const isSelfClosing = !isClosing && inner.trimEnd().endsWith("/");
  const attrSlice = inner.slice(nameEnd);
  return { name, isClosing, isSelfClosing, attrSlice };
}

function resolveSafeHttpUrl(href: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(decodeHtmlEntities(href.trim()), baseUrl);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") return resolved.href;
  } catch {
    // ignore malformed or non-http links
  }
  return null;
}

function normalizeMarkdownOutput(raw: string): string {
  return raw
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Single-pass O(n) linear HTML tokenizer & Markdown extractor.
 * Immune to quadratic backtracking on unclosed tags (e.g. 2 MB of repeated unclosed `<li>`).
 */
function parseHtmlLinear(html: string, finalUrl: string): ExtractedWebArticle {
  let lowerHtml: string | null = null;
  let ogTitle = "";
  let titleBuf = "";
  let h1Title = "";
  let canonicalUrl = finalUrl;

  let inTitle = false;
  let inH1 = false;
  let inPre = false;
  let skipContainerDepth = 0;

  // Separate output buffers so <article>/<main> can be preferred without re-scanning HTML!
  const allOut: string[] = [];
  const articleOut: string[] = [];
  const mainOut: string[] = [];
  let articleDepth = 0;
  let mainDepth = 0;

  let activeLinkHref: string | null = null;
  let activeLinkText: string[] = [];

  const emit = (chunk: string) => {
    if (!chunk) return;
    if (activeLinkHref !== null) {
      activeLinkText.push(chunk);
      return;
    }
    allOut.push(chunk);
    if (articleDepth > 0) articleOut.push(chunk);
    if (mainDepth > 0) mainOut.push(chunk);
  };

  const flushLink = () => {
    if (activeLinkHref === null) return;
    const href = activeLinkHref;
    const label = activeLinkText.join("").replace(/\s+/g, " ").trim();
    activeLinkHref = null;
    activeLinkText = [];
    if (!label) return;
    const resolved = resolveSafeHttpUrl(href, canonicalUrl);
    emit(resolved ? `[${label}](${resolved})` : label);
  };

  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    const textEnd = lt === -1 ? len : lt;

    if (textEnd > i) {
      const rawText = html.slice(i, textEnd);
      if (inTitle) {
        if (titleBuf.length < 400) titleBuf += decodeHtmlEntities(rawText);
      } else if (skipContainerDepth === 0) {
        const decoded = decodeHtmlEntities(rawText);
        if (inH1 && h1Title.length < 400) h1Title += decoded;
        emit(inPre ? decoded : /\s/.test(decoded) ? decoded.replace(/\s+/g, " ") : decoded);
      }
    }

    if (lt === -1) break;

    // HTML comment <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    // Doctype / CDATA / processing instruction
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagClose(html, lt);
    if (gt === -1) {
      // Unterminated '<' at EOF — stop cleanly in O(1)
      break;
    }
    const tag = parseTagContent(html.slice(lt + 1, gt));
    i = gt + 1;
    if (!tag) continue;

    // Raw text noise blocks (<script>, <style>, <noscript>, <template>): jump linearly to closing tag
    if (!tag.isClosing && !tag.isSelfClosing && RAW_SKIP_TAGS.has(tag.name)) {
      if (lowerHtml === null) lowerHtml = html.toLowerCase();
      const closeNeedle = `</${tag.name}`;
      const closeIdx = lowerHtml.indexOf(closeNeedle, i);
      if (closeIdx === -1) {
        i = len;
      } else {
        const closeGt = html.indexOf(">", closeIdx + closeNeedle.length);
        i = closeGt === -1 ? len : closeGt + 1;
      }
      continue;
    }

    // Head metadata tags
    if (!tag.isClosing && tag.name === "meta" && !ogTitle) {
      const prop = readTagAttr(tag.attrSlice, "property")?.trim().toLowerCase();
      if (prop === "og:title") {
        const content = readTagAttr(tag.attrSlice, "content");
        if (content) ogTitle = decodeHtmlEntities(content).replace(/\s+/g, " ").trim().slice(0, 300);
      }
      continue;
    }
    if (!tag.isClosing && tag.name === "link" && canonicalUrl === finalUrl) {
      const rel = readTagAttr(tag.attrSlice, "rel")?.toLowerCase() ?? "";
      if (/\bcanonical\b/.test(rel)) {
        const href = readTagAttr(tag.attrSlice, "href");
        if (href) {
          const safe = resolveSafeHttpUrl(href, finalUrl);
          if (safe) canonicalUrl = safe;
        }
      }
      continue;
    }
    if (tag.name === "title") {
      inTitle = !tag.isClosing && !tag.isSelfClosing;
      continue;
    }

    // Container noise blocks (<nav>, <header>, <footer>, <aside>, <svg>, <iframe>)
    if (CONTAINER_SKIP_TAGS.has(tag.name)) {
      if (!tag.isClosing && !tag.isSelfClosing) skipContainerDepth += 1;
      else if (tag.isClosing && skipContainerDepth > 0) skipContainerDepth -= 1;
      continue;
    }
    if (skipContainerDepth > 0) continue;

    // Primary semantic regions
    if (tag.name === "article") {
      if (!tag.isClosing && !tag.isSelfClosing) articleDepth += 1;
      else if (tag.isClosing && articleDepth > 0) articleDepth -= 1;
    } else if (tag.name === "main") {
      if (!tag.isClosing && !tag.isSelfClosing) mainDepth += 1;
      else if (tag.isClosing && mainDepth > 0) mainDepth -= 1;
    }

    // Inline / structural Markdown emission
    if (tag.name === "pre") {
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        inPre = true;
        emit("\n\n```\n");
      } else if (tag.isClosing && inPre) {
        inPre = false;
        emit("\n```\n\n");
      }
      continue;
    }

    if (tag.name in HEADING_LEVELS) {
      const lvl = HEADING_LEVELS[tag.name];
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        if (lvl === 1) inH1 = true;
        emit(`\n\n${"#".repeat(lvl)} `);
      } else if (tag.isClosing) {
        flushLink();
        if (lvl === 1) inH1 = false;
        emit("\n\n");
      }
      continue;
    }

    if (tag.name === "a") {
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        const href = readTagAttr(tag.attrSlice, "href");
        if (href) {
          activeLinkHref = href;
          activeLinkText = [];
        }
      } else if (tag.isClosing) {
        flushLink();
      }
      continue;
    }

    if (tag.name === "li") {
      if (!tag.isClosing) {
        flushLink();
        emit("\n- ");
      } else {
        flushLink();
        emit("\n");
      }
      continue;
    }

    if (tag.name === "blockquote") {
      flushLink();
      emit(tag.isClosing ? "\n\n" : "\n\n> ");
      continue;
    }

    if (tag.name === "br") {
      emit("\n");
      continue;
    }

    if (BLOCK_BREAK_TAGS.has(tag.name)) {
      if (tag.isClosing) {
        flushLink();
        emit("\n\n");
      }
    }
  }

  flushLink();

  const articleMd = normalizeMarkdownOutput(articleOut.join(""));
  const mainMd = normalizeMarkdownOutput(mainOut.join(""));
  const allMd = normalizeMarkdownOutput(allOut.join(""));
  const markdown = articleMd.length >= 60 ? articleMd : mainMd.length >= 60 ? mainMd : allMd;

  const fallbackHost = (() => {
    try {
      return new URL(finalUrl).hostname;
    } catch {
      return "Untitled Web Page";
    }
  })();
  const title = (
    ogTitle ||
    titleBuf.replace(/\s+/g, " ").trim() ||
    h1Title.replace(/\s+/g, " ").trim() ||
    fallbackHost
  ).slice(0, 300);

  const textContent = markdown
    .replace(/```[\s\S]*?```/g, (b) => b.replace(/```/g, " "))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#>-]+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();

  return {
    title,
    canonicalUrl,
    markdown,
    textContent,
    excerpt: textContent.slice(0, 300),
  };
}

/**
 * Extracts clean title, canonical URL, Markdown, plain text, and excerpt from HTML or plain/Markdown text.
 */
export function extractReadableContent(params: {
  rawBody: string;
  contentType: string;
  finalUrl: string;
}): ExtractedWebArticle {
  const isPlainOrMd = params.contentType === "text/plain" || params.contentType === "text/markdown";
  if (isPlainOrMd) {
    const cleaned = params.rawBody.replace(/\r\n/g, "\n").trim();
    const firstLine = cleaned.split("\n").find((l) => l.trim().length > 0)?.replace(/^#+\s*/, "").trim();
    let fallbackHost = "Untitled";
    try {
      fallbackHost = new URL(params.finalUrl).hostname;
    } catch {
      // keep default
    }
    const title = (firstLine || fallbackHost).slice(0, 300);
    const textContent = cleaned.replace(/\s+/g, " ").trim();
    return {
      title,
      canonicalUrl: params.finalUrl,
      markdown: cleaned,
      textContent,
      excerpt: textContent.slice(0, 300),
    };
  }

  return parseHtmlLinear(params.rawBody, params.finalUrl);
}
