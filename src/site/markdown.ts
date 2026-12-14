import { marked, type TokenizerAndRendererExtension, type Tokens } from "marked";
import { curlyQuotes } from "../quotes";
import { escapeHtml } from "./html";

// Digest markdown is agent-authored but quotes feed-derived text; raw html
// passes through as escaped text, never as markup.
marked.use({
  renderer: {
    html(token: unknown): string {
      const t = token as { text?: string; raw?: string } | string;
      return escapeHtml(typeof t === "string" ? t : (t.text ?? t.raw ?? ""));
    },
  },
});

// The digest is written in ascii and the page's faces draw U+0027 and U+0022
// as typewriter primes, so the quotes are set here, on leaf text tokens only.
// That is the whole of the prose and nothing else: a code span, a fenced
// block and a link's href are tokens of their own and keep the characters the
// agent wrote, and raw html passes through the renderer above as escaped
// text. Link text, image alt and a pen mark's contents are text tokens and
// are set like the rest of the sentence around them.
marked.use({
  walkTokens(token) {
    if (token.type !== "text" || token.tokens?.length) return;
    token.text = curlyQuotes(token.text);
  },
});

// Pen marks, the digest's hand-drawn emphasis: ==text== scribble-underlines,
// ((text)) circles. Inline extensions, so link urls tokenize first and a
// base64 == inside them is never touched.
const pen = (name: string, hint: string, pattern: RegExp, cls: string): TokenizerAndRendererExtension => ({
  name,
  level: "inline",
  start(src: string) {
    const i = src.indexOf(hint);
    return i < 0 ? undefined : i;
  },
  tokenizer(src: string) {
    const m = pattern.exec(src);
    if (!m) return undefined;
    return { type: name, raw: m[0], tokens: this.lexer.inlineTokens(m[1]!) };
  },
  renderer(token: Tokens.Generic) {
    return `<mark class="pen ${cls}">${this.parser.parseInline(token.tokens!)}</mark>`;
  },
});

marked.use({
  extensions: [
    pen("penU", "==", /^==([^=\n]+?)==/, "pen-u"),
    pen("penO", "((", /^\(\(([^()\n]+?)\)\)/, "pen-o"),
  ],
});

// Section headings carry an id, so a day's sections are addressable: a reader
// can link "the security half of today", and the two sections that point back
// up the page (Hacker News's clause for a story digested above, Threads naming
// the entries it connects) sit in the last sixth of a document ten phone
// screens tall. The slug is the heading's own visible text, so it survives the
// evening rewrite: the archive's eight section names have never collided
// within a day, and a link shared in the morning still lands in the evening.
const RESERVED = new Set(["views", "refresh-note"]);

/** The visible text of a heading, marks and links flattened to their words. */
const headingText = (token: Tokens.Heading): string =>
  token.tokens.map((t) => ("tokens" in t && t.tokens ? headingText(t as Tokens.Heading) : (t.raw ?? ""))).join("");

export const slugify = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// marked renders one document at a time and synchronously, so the per-document
// slug set lives here and is cleared by renderMarkdown before each parse. The
// two names the day page's own chrome holds are seeded in, because a digest
// section is free to be called anything and a duplicate id is a broken anchor
// rather than a visible fault.
let taken = new Set<string>();

marked.use({
  renderer: {
    heading(token: Tokens.Heading): string {
      const inner = this.parser.parseInline(token.tokens);
      const base = slugify(headingText(token)) || "section";
      let id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
      taken.add(id);
      return `<h${token.depth} id="${id}">${inner}</h${token.depth}>\n`;
    },
  },
});

/** Render digest markdown to HTML with raw-html neutralized. */
export const renderMarkdown = (md: string): string => {
  taken = new Set(RESERVED);
  return marked.parse(md) as string;
};
