/* The languages a code block may be in: what a block stores, its name, and
   the highlight.js grammar that colours it (features/editor/code-highlight.ts). */

export interface CodeLanguage {
  /** What a block stores. The first twelve are what Notes has always stored. */
  id: string;
  label: string;
  /** The highlight.js grammar, when there is one. */
  grammar?: string;
}

export const PLAIN_TEXT = "plain text";

export const CODE_LANGUAGES: readonly CodeLanguage[] = [
  { id: PLAIN_TEXT, label: "Plain text" },
  { id: "bash", label: "Bash", grammar: "bash" },
  { id: "c", label: "C", grammar: "c" },
  { id: "cpp", label: "C++", grammar: "cpp" },
  { id: "csharp", label: "C#", grammar: "csharp" },
  { id: "css", label: "CSS", grammar: "css" },
  { id: "diff", label: "Diff", grammar: "diff" },
  { id: "go", label: "Go", grammar: "go" },
  { id: "html", label: "HTML", grammar: "xml" },
  { id: "java", label: "Java", grammar: "java" },
  { id: "javascript", label: "JavaScript", grammar: "javascript" },
  { id: "json", label: "JSON", grammar: "json" },
  { id: "kotlin", label: "Kotlin", grammar: "kotlin" },
  { id: "markdown", label: "Markdown", grammar: "markdown" },
  { id: "php", label: "PHP", grammar: "php" },
  { id: "python", label: "Python", grammar: "python" },
  { id: "ruby", label: "Ruby", grammar: "ruby" },
  { id: "rust", label: "Rust", grammar: "rust" },
  { id: "sql", label: "SQL", grammar: "sql" },
  { id: "swift", label: "Swift", grammar: "swift" },
  { id: "typescript", label: "TypeScript", grammar: "typescript" },
  { id: "xml", label: "XML", grammar: "xml" },
  { id: "yaml", label: "YAML", grammar: "yaml" },
];

const BY_ID = new Map(CODE_LANGUAGES.map((language) => [language.id, language]));

/* What a Markdown fence or a pasted block may call a language. */
const ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  rs: "rust",
  golang: "go",
  rb: "ruby",
  kt: "kotlin",
  cs: "csharp",
  "c#": "csharp",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  h: "c",
  yml: "yaml",
  md: "markdown",
  htm: "html",
  svg: "xml",
  patch: "diff",
  text: PLAIN_TEXT,
  txt: PLAIN_TEXT,
  plain: PLAIN_TEXT,
  plaintext: PLAIN_TEXT,
};

/** The language a block's stored value names — "js" and "JavaScript" alike
 *  are JavaScript — or plain text for anything unknown. */
export function codeLanguage(value: string | undefined): CodeLanguage {
  const key = (value ?? "").trim().toLowerCase();
  return BY_ID.get(key) ?? BY_ID.get(ALIASES[key] ?? "") ?? BY_ID.get(PLAIN_TEXT)!;
}
