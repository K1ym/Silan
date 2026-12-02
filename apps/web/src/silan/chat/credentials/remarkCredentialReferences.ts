import type { PluggableList } from "unified";

import { CREDENTIAL_REF_TOKEN_PATTERN } from "./silanChatCredentials.logic";

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: Array<MdastNode>;
}

const SKIPPED_PARENT_TYPES = new Set(["code", "inlineCode", "link", "linkReference", "definition"]);

function transformCredentialReferences(node: MdastNode): void {
  if (!Array.isArray(node.children) || SKIPPED_PARENT_TYPES.has(node.type)) return;

  const nextChildren: Array<MdastNode> = [];
  let changed = false;

  for (const child of node.children) {
    if (
      child.type === "text" &&
      typeof child.value === "string" &&
      child.value.includes("[cred:")
    ) {
      const value = child.value;
      CREDENTIAL_REF_TOKEN_PATTERN.lastIndex = 0;
      let cursor = 0;
      let matchedAny = false;

      for (const match of value.matchAll(CREDENTIAL_REF_TOKEN_PATTERN)) {
        const start = match.index ?? 0;
        const raw = match[0];
        const slug = match[1];
        if (!slug) continue;
        matchedAny = true;
        if (start > cursor) {
          nextChildren.push({ type: "text", value: value.slice(cursor, start) });
        }
        nextChildren.push({
          type: "link",
          url: `t3-context://v1/credential/${slug}`,
          children: [{ type: "text", value: raw }],
        });
        cursor = start + raw.length;
      }

      if (matchedAny) {
        if (cursor < value.length) {
          nextChildren.push({ type: "text", value: value.slice(cursor) });
        }
        changed = true;
        continue;
      }
    }

    transformCredentialReferences(child);
    nextChildren.push(child);
  }

  if (changed) {
    node.children = nextChildren;
  }
}

function remarkSilanCredentialReferences() {
  return (tree: MdastNode) => {
    transformCredentialReferences(tree);
  };
}

/** Module-constant remark plugin list so ChatMarkdown's shared parse cache stays warm. */
export const SILAN_CREDENTIAL_REMARK_PLUGINS: PluggableList = [remarkSilanCredentialReferences];
