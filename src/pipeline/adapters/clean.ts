import * as cheerio from "cheerio";

// Zero-width characters some feeds inject as anti-scrape watermarks
// (stackoverflow.blog stamps ~1k of them into every title).
const INVISIBLES = /[\u200B-\u200D\uFEFF]/g;

export const stripInvisibles = (s: string): string => s.replace(INVISIBLES, "");

// A numeric reference written inside CDATA is literal text, not a reference,
// so the xml parser hands it on as-is and the-verge's titles arrive spelled
// "Apple&#8217;s". Content is spared because it goes through cheerio; a title
// never does, which is why this exists rather than reusing htmlToText — that
// would also read a title's <<History>> as a tag and eat it.
const NUMERIC_REF = /&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}));/g;

/** Decode numeric character references, once, leaving anything else alone. */
export function decodeNumericRefs(s: string): string {
  return s.replace(NUMERIC_REF, (whole, dec?: string, hex?: string) => {
    const code = dec === undefined ? Number.parseInt(hex!, 16) : Number.parseInt(dec, 10);
    // Nothing outside unicode, and no lone surrogate: String.fromCodePoint
    // throws on the first and the second only makes an unpaired half.
    if (code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
    return String.fromCodePoint(code);
  });
}

// An author arrives in three shapes. A plain string is the common one, and
// ars-technica's dc:creator is that string pretty-printed across lines. The
// third is an rss 2.0 <author> carrying child elements instead of text
// (blog.google, nextjs.org): the parser hands back its node for the whole
// element, name and job title and all, where the declared type says string.
// Atom's <author><name> never reaches here — rss-parser resolves that itself.
export function authorName(value: unknown): string | undefined {
  const raw =
    value !== null && typeof value === "object" && !Array.isArray(value) && "name" in value
      ? (value as { name: unknown }).name
      : value;
  const names = (Array.isArray(raw) ? raw : [raw])
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return names.length > 0 ? names.join(", ") : undefined;
}

// A style or script element carries text cheerio's .text() reads like any
// other, so a feed that ships its own markup chrome hands it straight to the
// summary: beehiiv stamps a table stylesheet into every tl;dr sec issue and
// all four in the archive open with the same 460 characters of css. Nothing
// inside either element is ever prose, so both go before the text is taken.
const NON_PROSE = "script, style";

// cheerio's .text() concatenates text nodes with nothing between them, so a
// block boundary contributes no separator and the collapse below has nothing
// to collapse: </p><p> stores "…in the event of a collision.Read full
// article". A feed that pretty-prints its markup survives on the newline
// between the tags, which is luck rather than handling — ars-technica sends
// the same footer block on every item and 272 of 275 archived bodies have it
// fused. Inline elements stay untouched, so "pre<b>fix</b>" is still one word.
// The set is the html rendering spec's block-level defaults, the deprecated
// ones included: center and dir still arrive from newsletter templates, and a
// selector that claims to cover block boundaries has to mean it.
const BLOCK =
  "address, article, aside, blockquote, br, caption, center, dd, details, dialog, " +
  "dir, div, dl, dt, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, " +
  "h5, h6, header, hgroup, hr, legend, li, main, menu, nav, ol, p, pre, search, " +
  "section, summary, table, tbody, td, tfoot, th, thead, tr, ul";

export function htmlToText(html: string): string {
  const $ = cheerio.load(html);
  $(NON_PROSE).remove();
  // Both sides, because a boundary is a boundary whichever element is missing
  // its whitespace, and the collapse makes the doubled space free.
  $(BLOCK).before(" ").after(" ");
  return stripInvisibles($.root().text()).replace(/\s+/g, " ").trim();
}

// A space in front of sentence punctuation is what is left when a word is
// taken out from in front of it. Nothing here can write one: htmlToText pads
// block boundaries only, and the collapse that follows leaves a single space
// between real words. Nobody types one either, so it reads as loss rather
// than style. The shape it catches is a feed that ships its inline labels out
// of place: vercel.com/atom renders "ByteDance's <label> is now available on
// <label>." as "ByteDance's is now available on .Seedance 2.5 FlashAI
// Gateway", and the sentence after it loses its object the same way.
// Measured over the 32-day archive: 102 of 126 vercel-blog items carry one
// (515 gaps), against 2 of 564 the-verge, 1 of 1,150 techmeme, 2 of 2,697
// tldr and 3 of 1,107 hacker-news, which on reading are ellipses and spaced
// punctuation rather than loss. The whitespace the lookahead asks for is
// load-bearing: without it the same sweep adds 67 items, 52 of them from
// sources with nothing wrong, on .NET, .cursorrules and query strings.
const TEXT_GAP = / [.,;:!?](?=\s|$)/;

/** True when extracted text carries a word-shaped hole before punctuation. */
export const hasTextGap = (text: string): boolean => TEXT_GAP.test(text);

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

// Syndicators tag the urls they carry, so a link copied out of the day's
// items reports sift's readers back to whoever forwarded the story (tldr
// stamps utm_source=tldrnewsletter on every link it sends). Named tags only,
// never the whole query: the same nyt link carries unlocked_article_code,
// and accessToken (bloomberg), reflink (wsj) and a youtube v= are the same
// kind of thing — drop those and the article stops opening.
const TRACKING = (name: string): boolean => name.startsWith("utm_") || name === "smid";

// A key is matched decoded (utm%5Fsource is utm_source to whoever reads it)
// and kept verbatim, so nothing but the tag itself is ever rewritten.
function paramName(param: string): string {
  const raw = param.split("=")[0]!;
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Drop a syndicator's tracking tags, keeping every other query param. */
export function stripTracking(url: string): string {
  // The fragment comes off first: a ? after a # is part of the fragment, not
  // a query, and teslarati sends links shaped exactly like that.
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  const tail = hash < 0 ? "" : url.slice(hash);
  const q = base.indexOf("?");
  if (q < 0) return url;
  const params = base
    .slice(q + 1)
    .split("&")
    .filter(Boolean);
  const kept = params.filter((p) => !TRACKING(paramName(p)));
  if (kept.length === params.length) return url;
  return base.slice(0, q) + (kept.length > 0 ? `?${kept.join("&")}` : "") + tail;
}

/** Keep a url only if it is absolute http(s); anything else (javascript:, data:,
 *  relative, malformed) collapses to null to defuse stored-href XSS at ingest. */
export function safeHttpUrl(url?: string): string | null {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
