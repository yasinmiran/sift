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
import { BASE_URL, GOATCOUNTER_URL, page, SITE_DESCRIPTION } from "./page";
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
          // The note's sheet goes where its markup goes: the rules named
          // `.refresh-note` on all 34 documents and dressed the element on the
          // one page that builds it (443 stripped bytes, 444 raw / 144 gzipped
          // a page). Same move as the bell's (#494) and the index's (#503).
          ...(i === 0 ? { styles: REFRESH_CSS } : {}),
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
        // Both blocks are this page's and nobody else's, so their sheets ride
        // with it rather than with the shared chrome.
        styles: `${INDEX_CSS}\n${NOTIFY_CSS}`,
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
