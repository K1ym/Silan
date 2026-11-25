import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SilanThoughtMarkdown } from "./SilanThoughtMarkdown";

describe("SilanThoughtMarkdown", () => {
  it("renders bold headings, inline code, and lists without leaving raw markdown asterisks", () => {
    const html = renderToStaticMarkup(
      <SilanThoughtMarkdown text="**Analyzing Current Input** I've been checking `state.ts`.\n\n- Verify **popover** surface\n- Keep *muted* prose" />,
    );

    expect(html).toContain("<strong>Analyzing Current Input</strong>");
    expect(html).toContain("<code>state.ts</code>");
    expect(html).toContain("<strong>popover</strong>");
    expect(html).toContain("<em>muted</em>");
    expect(html).not.toContain("**");
  });

  it("escapes raw HTML and neutralizes unsafe link schemes", () => {
    const html = renderToStaticMarkup(
      <SilanThoughtMarkdown text="Check <script>alert(1)</script> and [bad](javascript:alert(1)) or [ok](https://example.com)." />,
    );

    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="https://example.com"');
  });
});
