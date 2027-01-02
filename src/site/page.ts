// The shared page chrome: html shell, SEO head, design tokens and the
// backlink script every page carries.
import { stripCssComments } from "./css";
import { escapeHtml } from "./html";
import { stripScriptComments } from "./script";

export const BASE_URL = "https://sift.yasint.dev";
export const REPO_URL = "https://github.com/yasinmiran/sift";
export const GOATCOUNTER_URL = "https://yasin.goatcounter.com";
export const PUSH_URL = "https://sift-push.netlify.app";
export const VAPID_PUBLIC_KEY =
  "BOof2eUjrc1IGkMGlqiRdfB39JYdGHUK-D5GKt1TkxuaO169sUgmgpOWbdilWLVRhBufODdaBgluq3QDS-Bk9AY";
const BYLINE =
  '<span class="byline">by <a href="https://yasint.dev" data-backlink>yasin</a></span>';
// The webfont stylesheet is the page's only render-blocking request, so it
// decides when anything paints. It ships as a preload flipped to a stylesheet
// on arrival: the page paints in the fallback stacks straight away and swaps
// when the webfonts land, which is what display=swap already asks for. The
// noscript copy keeps the plain blocking link for readers without js.
//
// It asks for the six (family, weight, style) pairs the site renders and no
// more. Read off the browser rather than this file: over all 33 built pages
// at 390px, every text node resolves to Karla 400/600/700, Fraunces 500/600
// or Space Mono 400, and 0 of 6,870 resolve to italic (there is no
// font-style:italic in the sheet below, and no em, i, cite, dfn or var in the
// pages or the archived digests). The italic faces were never downloaded, so
// dropping them is 199 transferred bytes off this response; the weight range
// is the number that matters, because google instances a variable font to the
// range asked for and Karla at wght@400..700 is 24,320 bytes against 32,116 at
// 300..700, 24.3% off the one font file every reader loads for the body text.
// Fraunces keeps its full range: 200..900 and 500..600 serve the same 67,380
// byte file, so narrowing it would buy nothing and cost a weight. The cost of
// asking narrow is that an emphasis a digest has never written would be
// synthesised oblique, and a weight 300 nothing sets would clamp to 400.
const FONT_CSS =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,200..900&family=Karla:wght@400..700&family=Space+Mono:wght@400&display=swap";
const footer = (note?: string) => `<footer class="foot">
${BYLINE} &middot; <a class="feed" href="/feed.xml">rss</a>
<p class="foot-note">curated daily with help of AI; mistakes are unlikely, but possible. see <a href="${REPO_URL}/blob/main/AGENTS.md">AGENTS.md</a> for how it works.</p>
${note ? `<p class="foot-note">${note}</p>\n` : ""}</footer>`;
export const SITE_DESCRIPTION =
  "The day’s tech, sifted: a twice-daily digest of AI, devtools, security and industry news, one readable page per day.";

// The masthead's own sheet, handed to page() as `styles` by the two documents
// that build a masthead: the index (build.ts) and 404.html (not-found.ts).
// `class="head"`, `class="dot"` and `class="tag"` are written in those two
// places and nowhere else, never at runtime, and a digest cannot open one
// because markdown.ts renders raw html as escaped text. In the shared chrome
// the three rules were 178 raw bytes riding all 34 built documents and
// dressing an element on 2 of them, so the 32 day pages carried 5,696 bytes
// of sheet that nothing on them could match (#544). Fifth move of this shape
// (#494's bell 1,585, #503's hero 730, #532's refresh note 443, #540's prose
// and pen rules 2,274) and the first whose home is two callers rather than
// one, which is why it lives beside the shell both of them already import
// rather than in either page's module.
//
// Order inside the const is the order it had in the chrome. Order outside it
// is the `styles` slot's: nothing else in the sheet names .head, .dot or .tag
// (@media print hides .crumbs, .pager, .notify and .today-note, none of
// them), and h1 stays in the chrome because every day page sets one, so
// arriving later than h1 changes nothing it did not already win.
export const MASTHEAD_CSS = `.dot{color:var(--accent)}
.head{display:flex;justify-content:space-between;align-items:center;gap:1rem 1.5rem;flex-wrap:wrap;margin:0 0 2.5rem}
.tag{color:var(--muted);margin:0}`;

export interface PageMeta {
  title: string;
  description: string;
  path: string;
  type: "website" | "article";
  noindex?: true;
  /**
   * Css for a block only this page carries, appended inside the shell's one
   * `<style>` so the stripper reaches its comments like the rest of the sheet.
   * It lands exactly where the notify family used to sit, between the
   * view-time notes and the print block: `.crumbs,.pager,.notify,.today-note`
   * under `@media print` has to stay LATER than `.notify{display:flex}` or
   * equal specificity hands print the author's flex and the bell prints. The
   * day page's `REFRESH_CSS` rides the same slot for the same reason from the
   * other side: `.refresh-note{margin}` has to stay later than `.today-note`'s,
   * since the note wears both classes and neither selector outranks the other.
   */
  styles?: string;
  footNote?: string;
  published?: string;
  modified?: string;
  jsonLd?: Record<string, unknown>;
}

export function page(
  { title, description, path, type, noindex, styles, footNote, published, modified, jsonLd }: PageMeta,
  body: string,
): string {
  const canonical = `${BASE_URL}/${path}`;
  const head = `<title>${escapeHtml(title)}</title>
${noindex ? '<meta name="robots" content="noindex">\n' : ""}<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:site_name" content="sift">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${BASE_URL}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="sift: the day’s tech, sifted">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${BASE_URL}/og.png">
${published ? `<meta property="article:published_time" content="${published}">\n` : ""}${
    modified && modified !== published ? `<meta property="article:modified_time" content="${modified}">\n` : ""
  }<meta name="theme-color" content="#0d0c0b">
<link rel="icon" type="image/svg+xml" href="/favicons/favicon.svg">
<link rel="icon" type="image/x-icon" href="/favicons/favicon.ico">
<link rel="icon" type="image/png" sizes="32x32" href="/favicons/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicons/favicon-16x16.png">
<link rel="apple-touch-icon" sizes="180x180" href="/favicons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="alternate" type="application/rss+xml" title="sift" href="/feed.xml">${
    jsonLd ? `\n<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>` : ""
  }`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preload" as="style" href="${FONT_CSS}" onload="this.rel='stylesheet'">
<noscript><link rel="stylesheet" href="${FONT_CSS}"></noscript>
<style>
/* Type, palette and substrate mirror yasint.dev (its tailwind theme + global.css). */
:root{color-scheme:dark;--bg:#0d0c0b;--surface:#1a1816;--text:#e8e2d9;--body:#b8b0a3;--bold:#d4cdc2;--muted:#7a7268;--faint:#5c564e;--accent:#d4976a;--accent-hover:#e8b08a;--border:#2a2622;--radius:9px}
*{box-sizing:border-box}
/* The font css above is not render-blocking, so every cold load paints the
   prose in the fallback stack and re-wraps it when Karla arrives: 137 to
   330px of movement on 16 of 16 day page readings, layout shift past the 0.1
   good threshold on 13 of 20. Karla runs 2.1% wider than Arial over the
   month's 1,144 digest lines and carries no line gap, so an Arial-keyed face
   scaled to it wraps where Karla wraps. Bold needs a face of its own: one
   face answers weight 700 with the regular glyphs. Latin-1 and the quotes
   the prose is set in and no more, because Karla draws all of that and none
   of the chrome's arrows, which stay with the stacks below, and a character
   the face declines paints unscaled; a reader with neither local name
   (android, most linux) loads no face and is where they were before. */
@font-face{font-family:"Karla fallback";src:local("Arial"),local("Liberation Sans");size-adjust:102.1%;ascent-override:90.1%;descent-override:24.5%;line-gap-override:0%;unicode-range:U+0-FF,U+2018-201D}
@font-face{font-family:"Karla fallback";font-weight:700;src:local("Arial Bold"),local("Liberation Sans Bold");size-adjust:99.4%;ascent-override:92.6%;descent-override:25.2%;line-gap-override:0%;unicode-range:U+0-FF,U+2018-201D}
html{scroll-behavior:smooth}
@media (min-width:1536px){html{font-size:19px}}
/* The break of last resort for the digest's own words. With the root at
   200% on a 320px screen, 11 of 32 archived day pages scrolled sideways on
   one unbreakable word, the widest by 30.5px. It lives here, not on .prose,
   so it also reaches the hero and row descriptions, and it only acts on a
   word the measure cannot hold: nothing that fits today moves. */
body{margin:0 auto;max-width:44rem;padding:3rem 1.25rem 5rem;background:var(--bg);color:var(--body);font:400 1rem/1.6 "Karla","Karla fallback",ui-sans-serif,system-ui,sans-serif;background-image:radial-gradient(circle,rgba(168,159,147,.045) 1px,transparent 1.3px);background-size:22px 22px;overflow-wrap:break-word}
body::before{content:"";position:fixed;inset:0;z-index:9999;pointer-events:none;opacity:.025;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noise'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noise)'/%3E%3C/svg%3E");background-repeat:repeat;background-size:256px 256px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:2px}
h1{font-family:"Fraunces",Georgia,serif;font-weight:600;font-size:2.1rem;letter-spacing:-.02em;margin:0 0 .25rem;color:var(--text)}
.mono{font-family:"Space Mono",ui-monospace,monospace;font-size:.85em}
.meta{color:var(--muted);font-size:.9rem;margin:.15rem 0 0}
.crumbs{margin:0 0 2rem}
.byline{font-size:.9rem;color:var(--muted)}
.byline a{color:var(--body)}
.feed{font-size:.9rem}
.foot{margin-top:4.5rem}
.foot-note{margin:.4rem 0 0;max-width:60%;font-size:.7rem;color:var(--muted)}
.foot-note a{color:var(--muted);text-decoration:underline dotted var(--faint);text-underline-offset:2px}
a{color:var(--accent);text-decoration:none;transition:color .2s}
a:hover{color:var(--accent-hover)}
.today-note{margin:0 0 1.5rem;padding:.85rem 1.1rem;border:1px solid var(--border);border-radius:var(--radius);color:var(--body);font-size:.92rem}
.today-note strong{color:var(--accent);font-weight:600}
/* The day page's own sheet arrives here, through the slot: .prose, .pager and
   the pen marks dress markup only build.ts's day loop emits, so the index and
   404.html were carrying 2,274 raw bytes each that nothing on them could
   match (DAY_CSS in build.ts, #540). Two ordering facts it relies on and this
   slot keeps: .prose/.pager arrive AFTER .today-note, which is safe because
   no element is inside both (.today-note is the index's #today, 404's #why
   and the day page's #refresh-note, all outside .prose), and they arrive
   BEFORE the print block below, which is what lets its display:none row
   still beat .pager{display:flex} at equal specificity.
   The print block keeps naming .pager and .prose code on purpose: it is one
   five-selector rule shared with :root, body, .crumbs, .notify and
   .today-note, and splitting it to save thirty bytes buys ordering risk. */
${styles ?? ""}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
/* Paper is the surface the palette cannot carry: chrome prints with
   background graphics off, so the sheet is white while every colour stays as
   declared -- --text at 1.29:1 against it, --bold 1.58, --body 2.15, --accent
   2.49. The same ten hexes read the other way round, no new colour, with
   --muted/--faint swapped because on paper the lighter one is the quieter.
   For the reader who does tick backgrounds on, background:none is half of
   it: color-scheme stays dark otherwise, so the ua canvas prints #121212 and
   the re-inked palette lands on it at 1.06:1. The scheme flips with the
   hexes. Hidden: navigation that cannot be followed, a button that
   cannot be tapped, and the view-time notes (.today-note covers
   .refresh-note), stale the moment they are printed. */
@media print{
:root{color-scheme:light;--text:#0d0c0b;--bold:#0d0c0b;--body:#1a1816;--muted:#5c564e;--faint:#7a7268;--accent:#0d0c0b;--accent-hover:#0d0c0b;--border:#b8b0a3}
body{max-width:none;padding:0;background:none}
body::before{display:none}
.crumbs,.pager,.notify,.today-note{display:none}
.prose code{background:none}
}
</style>
</head>
<body>
${body}
${footer(footNote)}
<script>
// First, because notify.ts waits on navigator.serviceWorker.ready to un-hide
// the bell at all: nothing below may be able to stop this line being reached.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
// Visitors arriving from yasint.dev carry ?from=<path>; remember it for the
// tab so the backlink returns them to the page they left, not the homepage.
// Where the reader denies site data the accessor itself throws, so both ends
// are guarded the way notify.ts guards its own localStorage. Returning
// someone to the page they left is a nicety; the worker is the product.
const from = new URLSearchParams(location.search).get("from");
if (from && from.startsWith("/") && !from.startsWith("//")) {
  try { sessionStorage.setItem("sift-from", from); } catch {}
}
let back = null;
try { back = sessionStorage.getItem("sift-from"); } catch {}
const link = document.querySelector("[data-backlink]");
if (link && back) link.href = "https://yasint.dev" + back;
// Installed apps resume from a snapshot with no refresh affordance; reload
// on foreground when the copy is likely stale. Browser tabs keep their state.
if (matchMedia("(display-mode: standalone)").matches || navigator.standalone === true) {
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 15 * 60000) location.reload();
  });
}
</script>
<script data-goatcounter="${GOATCOUNTER_URL}/count" async src="//gc.zgo.at/count.js"></script>
</body>
</html>
`;
  // The sheet above is the only `<style>` the shell emits and it closes inside
  // the head, so the first non-greedy match is it whatever the body carries.
  // The comments stay in this file; they stop riding to the reader.
  //
  // The bare `<script>` blocks are this file's and the ones build.ts,
  // today.ts, notify.ts and not-found.ts hand in with the body, and they are
  // the whole of the javascript a reader runs. The ld+json block and the
  // goatcounter tag carry attributes, so neither matches; a digest cannot open
  // one at all, since markdown.ts renders raw html as escaped text.
  return html
    .replace(/<style>([^]*?)<\/style>/, (_match, css: string) => `<style>${stripCssComments(css)}</style>`)
    .replace(
      /<script>([^]*?)<\/script>/g,
      (_match, js: string) => `<script>${stripScriptComments(js)}</script>`,
    );
}
