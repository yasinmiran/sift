// Renders digests/ into the static site: one page per day, the index,
// sitemap, robots and the 404 page (CLI: npm run site).
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontmatter } from "../digest/frontmatter";
import { curlyQuotes } from "../quotes";
import { readSlidePosts } from "../slides/data";
import { formatDay } from "./day-format";
import { escapeHtml } from "./html";
import { renderMarkdown } from "./markdown";
import { notFoundPage } from "./not-found";
import { NOTIFY_CSS, notifyBlock } from "./notify";
import { BASE_URL, GOATCOUNTER_URL, MASTHEAD_CSS, page, SITE_DESCRIPTION } from "./page";
import { SW_SOURCE } from "./sw";
import { REFRESH_CSS, refreshNote, todayScript } from "./today";

interface Digest {
  day: string;
  title: string;
  description: string;
  body: string;
}

// The title and the description are display strings on four surfaces each
// (the h1 and the index row, og:title, the feed, the ld+json), so they are
// set in the face's own quotes here, once, rather than at each of them. The
// body is set inside renderMarkdown, where the token stream keeps code and
// urls out of it. digests/ itself is never rewritten: latest.json hashes the
// file, so a reader's notification still fires on the digest changing and
// never on a deploy.
function parseDigest(day: string, raw: string): Digest {
  const { meta, body } = parseFrontmatter(raw);
  return {
    day,
    title: curlyQuotes(meta?.title ?? `sift: ${day}`),
    description: curlyQuotes(meta?.description ?? ""),
    body,
  };
}

// The two drops the whole site is built around: the morning digest lands
// right after the 04:34 UTC run, the evening rewrite right after 16:34.
// One helper so the schedule is written down once — rss reads it as an
// http-date, structured data, Open Graph and the sitemap as ISO 8601.
type Drop = readonly [hour: number, minute: number];
const AM_DROP: Drop = [4, 34];
const PM_DROP: Drop = [16, 34];

function dropAt(day: string, [hour, minute]: Drop): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, hour, minute));
}

const feedDate = (day: string, drop: Drop): string => dropAt(day, drop).toUTCString();
// Seconds, no milliseconds: still ISO 8601, and the drop is a schedule.
const isoDate = (day: string, drop: Drop): string =>
  dropAt(day, drop).toISOString().replace(/\.\d{3}Z$/, "Z");

// Slot follows time, not trigger (AGENTS.md): the morning run writes the am
// carousel post, the evening one appends pm, and a day whose morning was
// skipped gets its single post as pm, covering the full day. So the slots
// present are the drops that produced the page — the first is when it went
// up, the last when it last changed. A pm-only day published once, in the
// evening, and was never rewritten.
//
// Read defensively: an unreadable carousel is verify.ts's error to report,
// never a reason the site fails to build, and a day without one falls back
// to the morning drop rather than guessing.
function dropsOf(rootDir: string, day: string): { published: Drop; modified: Drop } {
  let slots: string[] = [];
  try {
    slots = readSlidePosts(rootDir, day)?.posts.map((p) => p.slot) ?? [];
  } catch {
    slots = [];
  }
  return {
    published: slots.length > 0 && !slots.includes("am") ? PM_DROP : AM_DROP,
    modified: slots.includes("pm") ? PM_DROP : AM_DROP,
  };
}

const AUTHOR = { "@type": "Person", name: "Yasin", url: "https://yasint.dev" };

// A day page is where readers land: feed.xml carries nothing but day pages
// and the sitemap is 32 of them to one index, so the index is the page
// almost nobody arrives at. The prose leans on the sequence too — 18 of the
// 32 archived digests reach back to a previous day ("yesterday's report") —
// which until now pointed at a page the reader had no link to. Both
// neighbours are optional: the newest day has no later one, and the oldest
// loses its earlier one as days roll off the month.
//
// The direction word is --body, not the --muted the rest of the page chrome
// uses: at .85em of .95rem it is ~13px, where AA wants 4.5:1, and --muted is
// 4.13:1 against --bg (that gap is #110, open since 08-29). Size and the mono
// face carry the hierarchy here instead of colour.
// The label reads "earlier Tue, Oct 20 digest", not "earlier digest, Tue,
// Oct 20": wcag 2.5.3 wants the visible words contained in the accessible
// name, in their visible order, so a reader driving the page by voice can say
// what they see. `digest` between the two words broke that on every pager
// link. The space before the date is the other half of the same rule -- the
// link's two lines are flex items, so without it the name concatenates to
// "earlierTue", and whitespace between flex items does not render.
function pager(earlier?: string, later?: string): string {
  if (!earlier && !later) return "";
  const link = (day: string, dir: "earlier" | "later"): string => {
    const arrow = dir === "earlier" ? "&larr; earlier" : "later &rarr;";
    const rel = dir === "earlier" ? "prev" : "next";
    return `<a class="${dir}" rel="${rel}" href="${day}.html" aria-label="${dir} ${formatDay(day)} digest"><span class="mono">${arrow}</span> ${formatDay(day)}</a>`;
  };
  return `<nav class="pager" aria-label="nearby days">${earlier ? link(earlier, "earlier") : ""}${
    later ? link(later, "later") : ""
  }</nav>`;
}

// The day page's own sheet. `.prose` dresses what renderMarkdown emits,
// `.pager` the nav below it and the three pen rules the marks inside it: all
// of it answers markup this loop builds and nothing else does, so the chrome
// was handing 2,274 raw bytes to index.html and the same to 404.html, where
// no element can match a line of it: 6.7% raw and 5.2% gzipped off the index,
// 21.7% and 15.0% off 404.html, the page pages serves for every missing path.
// The tree reads -4,548 raw and -947 gzipped, net of the 4 to 8 gzipped bytes
// each day page pays back for compressing its sheet in a new order (raw is
// identical there, the same lines in a different place). Fourth move of this shape (#494's bell
// 1,585, #503's hero 730, #532's refresh note 443) and the first to read the
// high end of the sweep rather than the low: a block can be dead on two
// documents and alive on thirty-two. (#540)
//
// Order inside the const is the order it had in the chrome, which the pen
// fallback needs: `@media print,(forced-colors:active)` has to arrive after
// the `.pen-u`/`.pen-o` backgrounds it blanks. Order outside it is the
// `styles` slot's, documented at the slot in page.ts: after `.today-note`,
// before the print block.
const DAY_CSS = `.pager{display:flex;gap:1.5rem;margin:3.5rem 0 0;padding-top:1.5rem;border-top:1px solid var(--border);font-size:.95rem}
.pager a{display:flex;flex-direction:column;gap:.15rem}
.pager .later{margin-left:auto;text-align:right}
.pager .mono{color:var(--body);transition:color .2s}
.pager a:hover .mono{color:var(--accent-hover)}
.prose{margin-top:2rem;line-height:1.72}
.prose p{margin:1.5em 0}
.prose a{border-bottom:1px dotted var(--faint);transition:color .2s,border-color .2s}
.prose a:hover{border-bottom-color:var(--accent)}
.prose h2{font-family:"Fraunces",Georgia,serif;font-weight:600;font-size:1.35rem;margin:2.2rem 0 .6rem;color:var(--text);letter-spacing:-.01em}
.prose li{margin:.45rem 0}
.prose ul li::marker{color:var(--faint)}
.prose ol li::marker{color:var(--muted)}
.prose strong{color:var(--bold)}
.prose blockquote{margin:1rem 0;padding:.5rem 1rem;border-left:2px solid var(--accent);color:var(--bold)}
/* 8 of the month's 39 marks wrap at 320px, 3 at 1280. Sliced (the initial
   value) one image spans the whole inline box and each line gets a piece:
   half an ellipse, or a flat stretch of the scribble. Cloned, every line
   gets the mark, and the off-screen border below closes on each. */
mark.pen{background-color:transparent;color:var(--bold);-webkit-box-decoration-break:clone;box-decoration-break:clone}
.pen-u{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 12' preserveAspectRatio='none'%3E%3Cpath d='M3 8 C 20 4, 38 10, 58 7 S 95 9, 117 5' fill='none' stroke='%23d4976a' stroke-width='2.6' stroke-linecap='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-size:100% .5em;background-position:0 103%;padding-bottom:.1em}
/* Clone is right for the scribble and wrong for a closed shape: each line
   fragment gets its own complete ellipse, so one circled phrase reads as two
   ovals around two half-phrases, and the print border draws two pills. An
   inline-block is one box however many lines it takes, so clone never has to
   decide and the ellipse stretches around the wrapped phrase instead. Capped
   at the measure, because a circle that cannot break scrolls the page the
   moment text is enlarged: 11-21's 30-character circle ran off the edge at
   150% text zoom and 576px wide in a 320px viewport at 200%. The explicit
   line-height keeps the one-line case the size it was. */
.pen-o{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 44' preserveAspectRatio='none'%3E%3Cpath d='M60 3 C 94 1, 118 11, 117 22 C 116 34, 90 42, 56 41 C 24 40, 2 33, 2 21 C 2 10, 28 2, 76 3' fill='none' stroke='%23d4976a' stroke-width='2.4' stroke-linecap='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-size:100% 100%;padding:.28em .65em;margin:0 .1em;display:inline-block;max-width:100%;line-height:1.2}
.prose code{font-family:"Space Mono",ui-monospace,monospace;font-size:.85em;background:var(--surface);color:var(--accent);padding:.1em .35em;border:1px solid var(--border);border-radius:4px}
/* The pen marks are background images, so the two surfaces that are not a
   screen both drop them and the one phrase a day is meant to stop on reads
   as ordinary text: chrome prints backgrounds off, and forced-colors
   repaints to the reader's own two colours. currentColor is already the
   re-inked --bold on paper and the system text colour in high contrast, so
   the scribble becomes a rule and the circle an outline, no new hex. */
@media print,(forced-colors:active){
.pen-u{background-image:none;border-bottom:2px solid currentColor}
.pen-o{background-image:none;border:1.5px solid currentColor;border-radius:1.2em}
}`;

// The hero and the day list are this page's and nobody else's: build.ts emits
// `.hero` and `.days` on the index alone, and site.test.ts has asserted that
// shape since the hero landed. The rules rode to the other 33 pages inside the
// shared sheet anyway, 730 stripped bytes and 145 gzipped a page that has no
// element any of them can match. They live here now, beside the markup they
// dress, so a later hero rule lands with the hero (#494's own argument, one
// block on from the bell). The shell interpolates them ahead of the print
// block, same as NOTIFY_CSS; nothing in between names either selector.
const INDEX_CSS = `.hero{display:block;margin:0 0 1.5rem;padding:0 0 2rem;border-bottom:1px solid var(--border)}
.hero .when{margin:0 0 .5rem;font-family:"Space Mono",ui-monospace,monospace;font-size:.8rem;color:var(--accent)}
/* The date inside that line is wrapped in .mono, the span the relabel
   script finds and the shape the rows below share. On a row the span's .85em
   answers Space Mono's larger x-height beside Karla; this line already IS
   Space Mono, so the shrink has nothing to answer and lands a second time:
   10.88px of date beside 12.8px of weekday in one face on one line, the
   smallest text the site sets. 93 of the 94 .mono spans over the 33 built
   pages sit in a Karla parent and keep the compensation; the hero's is the
   one that does not, so it takes its line's size back. */
.hero .when .mono{font-size:1em}
.hero .desc{margin:0;font-family:"Fraunces",Georgia,serif;font-weight:500;font-size:1.35rem;line-height:1.45;letter-spacing:-.01em;color:var(--text);transition:color .2s}
.hero:hover .desc{color:var(--accent-hover)}
.hero .read{display:inline-block;margin:.8rem 0 0;font-size:.9rem;color:var(--accent)}
.days{list-style:none;margin:0;padding:0}
.days li{border-bottom:1px solid var(--border)}
.days li:last-child{border-bottom:none}
/* The row is the link, same as .hero: the padding lives on the anchor so the
   description under the date is part of the target rather than beside it. */
.days a{display:block;padding:1rem 0;font-size:1.05rem}`;

export function buildSite(rootDir: string, outDir: string): { pages: number } {
  const dir = join(rootDir, "digests");
  const days = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
        .map((f) => f.slice(0, -3))
        .sort()
        .reverse()
    : [];
  // One read of each day's carousel, shared by the page head, the sitemap and
  // the feed, so the three cannot answer "when did this go up, when did it
  // last change" differently within one build.
  const digests = days.map((d) => ({
    ...parseDigest(d, readFileSync(join(dir, `${d}.md`), "utf8")),
    ...dropsOf(rootDir, d),
  }));

  // The built tree is a function of digests/ and public/, so it starts empty.
  // Writing into whatever was already there leaves the pages of a day that
  // has rolled off the month behind: rebuilt over a 32-page build, a 30-day
  // archive holds 32 day pages, and the two extras are named by nothing, not
  // the index, not the sitemap, not the feed, not the oldest survivor's
  // pager. Nothing stale has ever been published, because pages.yml builds
  // from a fresh checkout; the cost is to every local read of site/, which is
  // an instrument, and an instrument holding pages the site no longer has
  // reports a month that is not there.
  //
  // Ordering: this clears the whole directory, so the pages workflow's slides
  // step copies into site/ after `npm run site` and has to stay that way.
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const pub = join(rootDir, "public");
  if (existsSync(pub)) cpSync(pub, outDir, { recursive: true });

  for (const [i, d] of digests.entries()) {
    const published = isoDate(d.day, d.published);
    const modified = isoDate(d.day, d.modified);
    // digests runs newest-first, so the later day is the entry before this
    // one and the earlier day the entry after. Both ends are open: the
    // archive is a rolling month, so the newest day has no later neighbour
    // and the oldest loses its earlier one as days drop off the end.
    // "/", not "index.html": the index is the one page the site links back to
    // from everywhere, and every other declaration of its url says the bare
    // root -- the canonical tag, the sitemap, the manifest's start_url and
    // sw.js's notification fallback. Linking the file name served it under a
    // second url that nothing advertises, which goatcounter counts as its own
    // page. The 404's crumbs already said "/".
    //
    // The day page is the one page with two navigation landmarks, so both are
    // named: an unnamed nav reaches a screen reader's landmark list as a bare
    // "navigation" beside the pager's "nearby days", and the reader has to
    // enter it to learn what it is. axe's landmark-unique keys on the
    // role/name pair, so it passes either way; html-validate's unique-landmark
    // and the aria practices want the name.
    //
    // The refresh note rides the newest day alone. Its script asks the url for
    // a day, compares it with today in Oslo and returns when they differ, so
    // on every other page it parses, runs and does nothing -- and a page can
    // only be today's while its day is the archive's newest, since no digest
    // is dated ahead of the day it is written on. Emitted everywhere it was
    // 3,066 raw bytes and 1,093 gzipped a page, 9.1% of a day page raw and
    // 8.2% gzipped (33,750 -> 30,684 on 2026-12-28), dead on 31 of the 32
    // pages the month builds: 95,046 bytes of the tree, republished every
    // deploy. Same argument as the bell's sheet (1,585 / 356) and the hero's
    // (730 / 145), three times the size of either, and in javascript. The
    // read-time guard stays where it is: it is what makes a page that is
    // built as the newest and read the next morning fall quiet on its own.
    const body = `
      <nav class="crumbs" aria-label="archive"><a href="/">&larr; all days</a></nav>
      <main>
      <article>
      <header>
      <h1>${escapeHtml(d.title)}</h1>
      <p class="meta">${formatDay(d.day)}<span id="views" hidden></span></p>
      </header>
      ${i === 0 ? refreshNote() : ""}
      <div class="prose">${renderMarkdown(d.body)}</div>
      </article>
      ${pager(digests[i + 1]?.day, digests[i - 1]?.day)}
      </main>
<script>
fetch("${GOATCOUNTER_URL}/counter/" + encodeURIComponent(location.pathname) + ".json")
  .then((r) => (r.ok ? r.json() : null))
  .then((c) => {
    if (!c) return;
    const views = document.getElementById("views");
    const n = c.count.replace(/[\\u2009\\u202f]/g, ",");
    views.textContent = " \\u00b7 " + n + (n === "1" ? " view" : " views");
    views.hidden = false;
  })
  .catch(() => {});
</script>`;
    writeFileSync(
      join(outDir, `${d.day}.html`),
      page(
        {
          title: d.title,
          description: d.description,
          path: `${d.day}.html`,
          type: "article",
          // Both sheets go where their markup goes: DAY_CSS on every day page,
          // because every day page carries the prose, the pager and possibly a
          // mark; REFRESH_CSS on the newest alone, because only it builds the
          // note (443 stripped bytes, 444 raw / 144 gzipped a page). Same move
          // as the bell's (#494) and the index's (#503). REFRESH_CSS stays
          // last: `.refresh-note{margin}` has to beat `.today-note{margin}` at
          // equal specificity, and nothing in DAY_CSS names either.
          styles: i === 0 ? `${DAY_CSS}\n${REFRESH_CSS}` : DAY_CSS,
          published,
          modified,
          jsonLd: {
            "@context": "https://schema.org",
            "@type": "NewsArticle",
            headline: d.title,
            description: d.description,
            datePublished: published,
            dateModified: modified,
            author: AUTHOR,
            image: `${BASE_URL}/og.png`,
            mainEntityOfPage: `${BASE_URL}/${d.day}.html`,
          },
        },
        body,
      ),
    );
  }

  const [newest, ...rest] = digests;
  const hero = newest
    ? `<a class="hero" href="${newest.day}.html" data-day="${newest.day}">
        <p class="when"><span class="mono">${newest.day}</span> &middot; ${formatDay(newest.day)}</p>
        <p class="desc">${escapeHtml(newest.description)}</p>
        <span class="read">read the digest &rarr;</span>
      </a>`
    : `<p class="meta">nothing sifted yet.</p>`;
  // The hero is a block link over its date, description and read-on line, and
  // the rows under it used to link the date alone with the description sitting
  // outside the anchor: 184x19 of a 350x154 row on a phone, so the sentence
  // telling the reader what the day was about was the dead part of it. Both
  // shapes now wrap the description, which is hit area only -- `.meta` keeps
  // its own colour and size, so the row renders exactly as before.
  const list =
    rest.length === 0
      ? ""
      : `<ul class="days">${rest
          .map(
            (d) => `
        <li>
          <a href="${d.day}.html" data-day="${d.day}"><span class="when"><span class="mono">${d.day}</span> &middot; ${formatDay(d.day)}</span>
          <p class="meta">${escapeHtml(d.description)}</p></a>
        </li>`,
          )
          .join("")}</ul>`;
  writeFileSync(
    join(outDir, "index.html"),
    page(
      {
        title: "sift: the day’s tech, sifted",
        description: SITE_DESCRIPTION,
        path: "",
        type: "website",
        // Every block here is this page's, so their sheets ride with it rather
        // than with the shared chrome. MASTHEAD_CSS is the one shared with a
        // second caller (404.html builds the same header), so it lives in
        // page.ts; the other two are the index's alone.
        styles: `${MASTHEAD_CSS}\n${INDEX_CSS}\n${NOTIFY_CSS}`,
        footNote: "this page keeps a rolling month of days; older ones live on in the repo’s git history.",
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "sift",
          url: `${BASE_URL}/`,
          description: SITE_DESCRIPTION,
          author: AUTHOR,
        },
      },
      `<header class="head"><div><h1>sift<span class="dot">.</span></h1><p class="tag">the day’s tech, sifted</p></div>${notifyBlock()}</header>` +
        `<main><section id="today" class="today-note" hidden></section>${hero}${list}</main>${todayScript()}`,
    ),
  );

  // lastmod is what a crawler polls to decide on a recrawl, so it has to move
  // when the evening rewrite moves the page. The index is rebuilt from the
  // newest day's description, so it changes on that day's drops.
  const lastmodOf = (d: { day: string; modified: Drop }): string => isoDate(d.day, d.modified);
  const urls = [
    { loc: `${BASE_URL}/`, lastmod: newest ? lastmodOf(newest) : "" },
    ...digests.map((d) => ({ loc: `${BASE_URL}/${d.day}.html`, lastmod: lastmodOf(d) })),
  ];
  writeFileSync(
    join(outDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`)
      .join("\n")}\n</urlset>\n`,
  );
  // The evening rewrite is a third more digest under the same url (median
  // +3.1k bytes and +11 links across the archive's 30 two-commit days), and
  // on the 10 of those where the description held, the item is otherwise
  // byte-identical morning and evening. rss has no pubDate for "changed":
  // moving it would restate when the day went up and reshuffle every
  // reader's sort, and a fresh guid would publish the day twice. atom:updated
  // is the element for it in the namespace this feed already declares, so the
  // feed answers "when did this last change" with the same instant the page
  // head and the sitemap do. lastBuildDate is the channel half, read off the
  // newest day's drop rather than the build clock, so a rebuild that changes
  // nothing leaves the feed byte-identical.
  writeFileSync(
    join(outDir, "feed.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>sift</title>
<link>${BASE_URL}/</link>
<atom:link href="${BASE_URL}/feed.xml" rel="self" type="application/rss+xml"/>
<description>${escapeHtml(SITE_DESCRIPTION)}</description>
<language>en</language>${
      newest ? `\n<lastBuildDate>${feedDate(newest.day, newest.modified)}</lastBuildDate>` : ""
    }
${digests
  .map((d) => {
    const updated = isoDate(d.day, d.modified);
    const rewritten = updated !== isoDate(d.day, d.published);
    return `<item>
<title>${escapeHtml(d.title)}</title>
<link>${BASE_URL}/${d.day}.html</link>
<guid>${BASE_URL}/${d.day}.html</guid>
<description>${escapeHtml(d.description)}</description>
<pubDate>${feedDate(d.day, d.published)}</pubDate>${rewritten ? `\n<atom:updated>${updated}</atom:updated>` : ""}
</item>`;
  })
  .join("\n")}
</channel>
</rss>
`,
  );
  if (newest) {
    // latest.json lets the push service notice same-day rewrites: the hash
    // only changes when the digest file itself does, never on code deploys.
    const raw = readFileSync(join(dir, `${newest.day}.md`));
    writeFileSync(
      join(outDir, "latest.json"),
      `${JSON.stringify({ day: newest.day, digest: createHash("sha256").update(raw).digest("hex") })}\n`,
    );
  }
  writeFileSync(join(outDir, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${BASE_URL}/sitemap.xml\n`);
  writeFileSync(join(outDir, "sw.js"), SW_SOURCE);
  writeFileSync(join(outDir, "404.html"), notFoundPage());

  return { pages: digests.length + 1 };
}

const invokedDirectly = process.argv[1]?.endsWith("build.ts");
if (invokedDirectly) {
  console.log(JSON.stringify(buildSite(resolve("."), resolve("site"))));
}
