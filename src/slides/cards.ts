import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatDay } from "../site/day-format";
import { escapeHtml } from "../site/html";
import { curlyQuotes } from "../quotes";
import type { SlidePost, SlideTerm } from "./data";

// The instagram carousel model: cover + the post's story slides + cta,
// rendered from the agent-scripted post in data/slides/{day}.json.
export interface CoverCard {
  kind: "cover";
  day: string;
  slot: "am" | "pm";
  hook: string;
}

export interface StoryCard {
  kind: "story";
  category: string;
  title: string;
  desc: string;
  terms: SlideTerm[];
}

export interface CtaCard {
  kind: "cta";
}

export type SlideCard = CoverCard | StoryCard | CtaCard;

const MAX_HOOK = 120;
const MAX_TITLE = 120;
const MAX_DESC = 110;

const stripMarks = (s: string): string => s.replace(/==/g, "").replace(/\(\(|\)\)/g, "");

// A truncated pair of pen markers would leak literal == onto the card.
const dropUnpairedMarks = (s: string): string => {
  let out = s;
  if (((out.match(/==/g) ?? []).length & 1) === 1) out = out.replace(/==/g, "");
  if ((out.match(/\(\(/g) ?? []).length !== (out.match(/\)\)/g) ?? []).length) {
    out = out.replace(/\(\(|\)\)/g, "");
  }
  return out;
};

// Ending on a clause reads better than ending mid-phrase, but only when the
// clause boundary is not throwing the budget away: a comma past 40% of the
// cap used to beat a word break at 99% of it, which left one alt text at 43
// of its 100 characters with the why-it-matters clause gone. Both boundaries
// now have to keep most of what was asked for, and a run of text with no
// boundary at all still cuts hard rather than vanishing.
const KEEP = 0.8;

// A cut ends on the words that survived it, never on the punctuation that was
// joining them to the text now gone: altText's own ":" when a title fills the
// whole budget, or a ";" the word boundary landed one character past. Both are
// characters trimEnd() had no reason to take. The clause boundary picks the
// index of its comma and so has never carried one here; the hard cut at
// max - 1 respects no boundary at all and would, hence the comma in the class.
const trimTail = (s: string): string => s.replace(/[\s,;:]+$/, "");

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const floor = max * KEEP;
  const comma = cut.lastIndexOf(", ");
  const space = cut.lastIndexOf(" ");
  const at = comma >= floor ? comma : space >= floor ? space : max - 1;
  return `${trimTail(cut.slice(0, at))}…`;
}

// Marks render with no width, so a string fits when its visible text does.
const fit = (s: string, max: number): string =>
  stripMarks(s).length <= max ? s : dropUnpairedMarks(truncate(s, max));

/** The renderable cards for one post; the caps are a defensive net, verify gates first. */
export function buildCards(day: string, post: SlidePost): SlideCard[] {
  return [
    { kind: "cover", day, slot: post.slot, hook: stripMarks(truncate(post.hook, MAX_HOOK)) },
    ...post.slides.map(
      (slide): StoryCard => ({
        kind: "story",
        category: truncate(slide.category, 28),
        title: fit(slide.title, MAX_TITLE),
        desc: fit(slide.desc, MAX_DESC),
        terms: slide.terms ?? [],
      }),
    ),
    { kind: "cta" },
  ];
}

const MAX_ALT = 100;

// The ends a desc can be handed over on: each of its own sentence stops, plus
// its end for a desc that carries no final punctuation. An inner "." only
// counts when whitespace follows, which keeps $1.4T and 50 C. whole; across
// the archive's 338 descs all 57 inner stops are real sentence ends, so no
// abbreviation list earns its place here.
const sentenceEnds = (s: string): number[] => [
  ...[...s.matchAll(/[.?!](?=\s|$)/g)].map((m) => m.index + 1),
  s.length,
];

// A story card's alt is the only thing a screen reader on instagram is ever
// given, and "{title}: {desc}" runs 147 characters at the median against a
// 100-character budget: the cut landed inside the why-it-matters clause on 337
// of the archive's 338 story cards, leaving a median of 25 desc characters and
// an ellipsis where the point should be. A second clause promised and not
// delivered reads worse than no second clause, so the desc now arrives in whole
// sentences or not at all. It costs little: every title in the archive fits the
// budget on its own (median 68, max 96), and 13 cards still carry a desc
// sentence. `truncate` stays for a title that one day does not fit.
function storyAlt(card: StoryCard): string {
  const title = stripMarks(card.title);
  const desc = stripMarks(card.desc);
  const room = MAX_ALT - title.length - ": ".length;
  const end = sentenceEnds(desc).filter((i) => i <= room).pop();
  return end === undefined ? truncate(title, MAX_ALT) : `${title}: ${desc.slice(0, end)}`;
}

/** Screen-reader text for a rendered card, capped to instagram's alt length. */
export function altText(card: SlideCard): string {
  // The cover has nothing droppable to give back, so its hook is still cut.
  if (card.kind === "cover") return truncate(`sift, ${formatDay(card.day)}: ${card.hook}`, MAX_ALT);
  if (card.kind === "story") return storyAlt(card);
  return "sift.yasint.dev: the day's tech, sifted twice daily";
}

export interface SlideMeta {
  day: string;
  slot: "am" | "pm";
  caption: string;
  hashtags: string[];
  cards: { file: string; alt: string }[];
}

/** The posting companion published beside a post's rendered pngs. */
export function slideMeta(day: string, post: SlidePost, cards: SlideCard[]): SlideMeta {
  return {
    day,
    slot: post.slot,
    caption: post.caption,
    hashtags: post.hashtags,
    cards: cards.map((card, i) => ({ file: `card-${i + 1}.png`, alt: altText(card) })),
  };
}

// Fonts ride inside every card as base64 woff2 so rendering never depends
// on the network and never falls back to a system serif.
let fontCss: string | null = null;
const fontFace = (family: string, file: string, weight: string): string => {
  const data = readFileSync(fileURLToPath(new URL(`fonts/${file}`, import.meta.url))).toString("base64");
  return `@font-face{font-family:'${family}';src:url(data:font/woff2;base64,${data}) format('woff2');font-weight:${weight};font-style:normal}`;
};
const fonts = (): string =>
  (fontCss ??= [
    fontFace("Fraunces", "fraunces.woff2", "500 600"),
    fontFace("Cormorant Garamond", "cormorant.woff2", "500"),
    fontFace("Karla", "karla.woff2", "400"),
    fontFace("Space Mono", "space-mono.woff2", "400"),
  ].join("\n"));

// Fraunces for the wordmark, Cormorant Garamond for display, Karla for text,
// Space Mono for labels: the site's own pairing at poster scale.
const SHELL_CSS = `
*{margin:0;box-sizing:border-box}
html,body{width:1080px;height:1350px;overflow:hidden}
body{position:relative;background:#0d0c0b;color:#b8b0a3;font-family:Karla,sans-serif;
background-image:radial-gradient(circle,rgba(168,159,147,.08) 1.4px,transparent 1.9px);background-size:24px 24px;
display:flex;flex-direction:column;padding:88px}
.wordmark{font-family:Fraunces,Georgia,serif;font-weight:600;letter-spacing:-.02em;color:#e8e2d9}
/* Cormorant's default figures are oldstyle, which on a poster-scale headline
   is a misread rather than a flourish: the 1 has no flag and sits at
   x-height, so "1password" ships as "ipassword" and "21 million" as
   "2i million". 185 of the archive's 421 display strings carry a digit and
   81 carry a 1, on 30 of 32 days, and the Karla desc under the same title
   already sets its numbers lining. lnum is in the bundled subset, so this
   asks the same face for its other figure set. Measured across all 484
   built cards: 0 overflow either way, tightest footer gap 211px before and
   after, 1 card reflows. */
.display{font-family:'Cormorant Garamond',Georgia,serif;font-weight:500;letter-spacing:-.005em;color:#e8e2d9;text-wrap:balance;font-variant-numeric:lining-nums}
/* A title's underline wraps on 17 of the archive's 98 marked cards, one of
   them over three lines, and box-decoration-break starts at "slice": the one
   scribble is laid across the whole inline box and each line gets the piece
   that falls in it, a flat segment where the curve should be. "clone" draws
   the stroke under every line. */
.pen-u{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 12' preserveAspectRatio='none'%3E%3Cpath d='M3 8 C 20 4, 38 10, 58 7 S 95 9, 117 5' fill='none' stroke='%23d4976a' stroke-width='3.2' stroke-linecap='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-size:100% .5em;background-position:0 103%;padding-bottom:.1em;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.dot{color:#d4976a}
.mono{font-family:"Space Mono",monospace}
.top{display:flex;justify-content:space-between;align-items:baseline}
/* No auto margin on this row. Flexbox hands a column's free space to its auto
   margins in equal shares, so a third one is not neutral: the body block above
   asks to be centred with margin:auto 0, and a margin-top:auto here split
   the space three ways instead of two, giving the block one share above and
   two below. Driven in chromium over the archive's 62 posts, that sat every
   cover 90-115px (median 105) above its declared centre, gaps 210/420 rather
   than 315/315, and every cta 136px; the 386 story cards never showed it,
   because their block opens on a fixed 192px and the column already had the
   one auto margin. The footer does not need it either: the body block's own
   auto bottom margin takes the whole gap, and the row stayed on y=1262 on
   all 124 cards either way. */
.bottom{display:flex;justify-content:space-between;align-items:baseline}
.count{font-family:"Space Mono",monospace;font-size:28px;color:#5c564e}
.terms{margin-top:48px;max-width:820px}
.terms p{font-size:28px;line-height:1.5;color:#7a7268;padding-left:1.2em;text-indent:-1.2em}
.terms .abbr{font-family:"Space Mono",monospace;font-size:26px}
.label{font-family:"Space Mono",monospace;font-size:30px;letter-spacing:.08em;color:#d4976a}
.muted{color:#7a7268}
`;

// Size follows the ink, not the string: "==five weeks==" is 14 characters of
// source and 10 of rendered text, enough to push a title over a breakpoint and
// set it a size down for nothing a reader can see. Same invariant `fit` and
// `closeLine` already work from. A trailing period stays counted, since
// `closeLine` drops it only to hand the stop to the accent dot and the line
// keeps its width either way.
const fontSize = (text: string, big: number, mid: number, small: number): number => {
  const len = stripMarks(text).length;
  return len > 100 ? small : len > 60 ? mid : big;
};

// A display line closes on the wordmark's period, in accent, which assumes
// the line brings no stop of its own. Six of the month's 62 cover hooks do
// ("…called that fear a hoax.") and rendered both, a black point beside an
// orange one at 92px. A line that already stops on a period hands it over:
// the mark stays, it is just the brand's now. One stopping on ? ! : ; or the
// truncation ellipsis keeps its own and takes no dot, which generalises the
// guard storyBody already had for … alone.
// Marks carry no width, so the stop is the last VISIBLE character: a title
// ending "the ==big deal.==" stops on the period, not on the marker, and
// reading the raw string would double the dot again one layer down. The
// trailing markers come off, the text under them is judged and trimmed, and
// they go back on so the underline still closes where it was drawn.
const ACCENT_DOT = '<span class="dot">.</span>';
const KEEPS_ITS_STOP = /(?:\.\.\.|…|[?!:;])$/;
const TRAILING_MARKERS = /(?:==|\)\))+$/;

function closeLine(text: string): { text: string; dot: string } {
  const markers = TRAILING_MARKERS.exec(text)?.[0] ?? "";
  const visible = markers ? text.slice(0, -markers.length) : text;
  if (KEEPS_ITS_STOP.test(visible)) return { text, dot: "" };
  if (!visible.endsWith(".")) return { text, dot: ACCENT_DOT };
  return { text: visible.slice(0, -1) + markers, dot: ACCENT_DOT };
}

// Cormorant's primes read as stray marks beside its drawn letters at 92px,
// and the agent's text carried 375 of them across the archive's display
// strings (145 in titles, 33 in hooks). The rule itself is shared with the
// day pages, which have the same defect in Fraunces and Karla.
/** Agent text on its way onto a card: set in the face's own quotes, then escaped. */
const typeset = (text: string): string => escapeHtml(curlyQuotes(text));

// Escape first, then let surviving underlines become hand-drawn strokes;
// circle marks are digest ink and render as plain text if they sneak in.
const inline = (text: string): string =>
  typeset(text)
    .replace(/==([^=\n]+?)==/g, '<span class="pen-u">$1</span>')
    .replace(/\(\(([^()\n]+?)\)\)/g, "$1");

function coverBody(card: CoverCard, counter: string): string {
  const when = `${formatDay(card.day)}${card.slot === "pm" ? ' <span class="dot">&middot; evening</span>' : ""}`;
  const hook = closeLine(card.hook);
  return `<div class="top"><span class="wordmark" style="font-size:88px">sift<span class="dot">.</span></span><span class="mono muted" style="font-size:30px;text-transform:lowercase">${when}</span></div>
<div style="margin:auto 0">
<p class="display" style="font-size:${fontSize(card.hook, 92, 78, 66)}px;line-height:1.22">${typeset(hook.text)}${hook.dot}</p>
<p class="mono" style="font-size:30px;margin-top:64px;color:#d4976a">swipe for the day’s stories &rarr;</p>
</div>
<div class="bottom"><span style="font-size:30px" class="muted">the day’s tech, sifted</span>${counter}</div>`;
}

function storyBody(card: StoryCard, counter: string): string {
  const terms = card.terms.length
    ? `<div class="terms">${card.terms
        .map((t) => `<p><span class="abbr">${typeset(t.abbr)}</span> &middot; ${typeset(t.gloss)}</p>`)
        .join("\n")}</div>`
    : "";
  const title = closeLine(card.title);
  return `<div class="top"><span class="label">${typeset(card.category)}</span>${counter}</div>
<div style="margin:192px 0 auto">
<h1 class="display" style="font-size:${fontSize(card.title, 78, 68, 58)}px;line-height:1.2;margin-bottom:48px">${inline(title.text)}${title.dot}</h1>
<p style="font-size:38px;line-height:1.5;color:#9a9184;max-width:820px;text-wrap:pretty">${inline(card.desc)}</p>
${terms}
</div>
<div class="bottom"><span></span><span class="wordmark" style="font-size:40px">sift<span class="dot">.</span></span></div>`;
}

function ctaBody(counter: string): string {
  return `<div class="top"><span class="wordmark" style="font-size:56px">sift<span class="dot">.</span></span>${counter}</div>
<div style="margin:auto 0;text-align:center">
<p class="display" style="font-size:78px;margin-bottom:40px">the full day, every day<span class="dot">.</span></p>
<p style="font-size:44px;color:#d4976a;margin-bottom:28px">sift.yasint.dev</p>
<p class="mono muted" style="font-size:30px">follow @sifted.dev &middot; link in bio</p>
</div>
<div class="bottom"><span style="font-size:30px" class="muted">free &middot; rss &middot; push notifications</span></div>`;
}

// A card exists to be screenshotted and a sheet to be glanced at; neither is
// a reader surface, and a card's visible text is the digest's own sentences,
// which is what a thin duplicate of the day page looks like to a crawler. The
// sheet is served from sift.yasint.dev and needs the directive; the cards stay
// in the build tree, and keep it because the file is a document either way. It
// renders nothing, so the pngs are untouched.
const NOINDEX = '<meta name="robots" content="noindex">';

/** One self-contained html document per card, 1080x1350. */
export function renderSlideHtml(card: SlideCard, index: number, total: number): string {
  const counter = `<span class="count">${index + 1}/${total}</span>`;
  const body =
    card.kind === "cover" ? coverBody(card, counter) : card.kind === "story" ? storyBody(card, counter) : ctaBody(counter);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${NOINDEX}
<style>${fonts()}${SHELL_CSS}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

/** A scrollable browser preview of one post's carousel at thumbnail scale. */
export function renderSheetHtml(label: string, cards: SlideMeta["cards"]): string {
  // The pngs, not the card html they came from: the sheet is the last look
  // before the sidecar posts, so it shows the image that gets posted rather
  // than a live re-render of it. It also keeps the card html, 150 KB apiece
  // for the fonts baked into each one, out of the published tree.
  const frames = cards
    .map(
      (card) =>
        `<div class="card"><img src="${card.file}" alt="${escapeHtml(card.alt)}" loading="lazy" width="1080" height="1350"></div>`,
    )
    .join("\n");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${NOINDEX}
<title>sift slides ${label}</title>
<style>
body{margin:0;background:#1a1816;color:#b8b0a3;font-family:system-ui;padding:32px}
h1{font-size:18px;font-weight:500;margin:0 0 24px}
.grid{display:flex;flex-wrap:wrap;gap:24px}
.card{width:378px;border:1px solid #2a2622;border-radius:10px;overflow:hidden}
img{display:block;width:100%;height:auto}
</style>
</head>
<body>
<h1>sift slides &middot; ${label} &middot; ${cards.length} cards</h1>
<div class="grid">
${frames}
</div>
</body>
</html>
`;
}
