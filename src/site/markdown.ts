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

/** Render digest markdown to HTML with raw-html neutralized. */
export const renderMarkdown = (md: string): string => marked.parse(md) as string;
