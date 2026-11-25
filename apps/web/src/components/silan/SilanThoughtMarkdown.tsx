import type { AnchorHTMLAttributes } from "react";
import { memo } from "react";
import { defaultUrlTransform, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";

import { createMarkdownRenderer } from "../chat/markdownRenderer";

function ThoughtLink({
  node: _node,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps) {
  return <a {...props} target="_blank" rel="noopener noreferrer" />;
}

const renderThoughtMarkdown = createMarkdownRenderer({
  remarkPlugins: [remarkGfm],
  rehypePlugins: [],
  components: {
    a: ThoughtLink,
  },
  urlTransform: defaultUrlTransform,
});

export const SilanThoughtMarkdown = memo(function SilanThoughtMarkdown({
  text,
}: {
  readonly text: string;
}) {
  const rendered = renderThoughtMarkdown(text);
  renderThoughtMarkdown.remember(text, rendered);
  return (
    <div
      data-silan-thought-prose=""
      className="space-y-1.5 text-xs leading-relaxed text-muted-foreground wrap-anywhere"
    >
      {rendered}
    </div>
  );
});
