import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { load } from "cheerio";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSite } from "../src/site/build";
import { DROP_TIMES, RELABEL, RETIRE_FOR_SUBSCRIBER, RETIRE_NOTE, TIME_LEFT } from "../src/site/today";

let root: string;
let out: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sift-site-"));
  out = join(root, "site");
  mkdirSync(join(root, "digests"), { recursive: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const digest = (day: string, body: string) =>
  writeFileSync(
    join(root, "digests", `${day}.md`),
    `---\ntitle: "The day's tech, sifted: ${day}"\ndescription: "top story of ${day}"\ndate: "${day}"\n---\n\n${body}\n`,
  );

// The digest agent's carousel script for the day; only the slots matter here,
// since the pm one is what marks a day as rewritten in the evening.
const slides = (day: string, slots: ("am" | "pm")[]) => {
  mkdirSync(join(root, "data", "slides"), { recursive: true });
  writeFileSync(
    join(root, "data", "slides", `${day}.json`),
    JSON.stringify({
      day,
      posts: slots.map((slot) => ({
        slot,
        hook: "hook",
        caption: "full digest at sift.yasint.dev (link in bio)",
        hashtags: ["#ai"],
        slides: [
          { number: 1, category: "ai", title: "t", desc: "d", url: "https://example.com/a" },
        ],
      })),
    }),
  );
};

// The shell script never runs under vitest, so drive the real emitted source
// in a stand-in scope, the way test/sw.test.ts drives sw.js: `with` sends
// every bare identifier through the proxy, so a denied storage throws on the
// read itself rather than from a method, which is what safari's "block all
// cookies" and chrome's block-all-site-data actually do.
function runShell(html: string, denied: string[]) {
  const source = html
    .split(/<script[^>]*>/)
    .map((chunk) => chunk.split("</script>")[0]!)
    .find((chunk) => chunk.includes("sift-from"))!;
  const registered: string[] = [];
  const remembered: string[] = [];
  const link: { href: string | null } = { href: null };
  const bindings: Record<string, unknown> = {
    location: { search: "?from=/notes", reload: () => {} },
    sessionStorage: { getItem: () => "/earlier", setItem: (_k: string, v: string) => remembered.push(v) },
    document: { querySelector: () => link, addEventListener: () => {} },
    navigator: { serviceWorker: { register: (path: string) => registered.push(path) } },
    matchMedia: () => ({ matches: false }),
  };
  const scope = new Proxy(bindings, {
    has: () => true,
    get: (target, key) => {
      if (key === Symbol.unscopables) return undefined;
      if (denied.includes(String(key))) throw new Error("SecurityError: the operation is insecure");
      return key in target ? target[String(key)] : (globalThis as Record<string, unknown>)[String(key)];
    },
  });
  new Function("scope", `with (scope) {${source}}`)(scope);
  return { registered, remembered, href: link.href };
}

// WCAG 2.x relative luminance and contrast, over the six-digit hexes the
// sheet writes its palette in.
const luminance = (hex: string): number => {
  const lin = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * Every `color:` rule in a built page's screen sheet, with its ratio against
 * --bg. Read off the stylesheet rather than the rendered DOM: the 10-20 sweep
 * on #110 walked the document at rest, which cannot reach a ::marker, a block
 * that is `hidden` until js un-hides it, or a button's disabled state, and
 * three of the site's below-AA roles are exactly those.
 */
function colourRoles(html: string): { selector: string; token: string; ratio: number }[] {
  const sheet = html.split("<style>")[1]!.split("</style>")[0]!.replace(/\/\*[\s\S]*?\*\//g, "");
  // The first :root is the screen palette; @media print declares the second,
  // re-inked for paper, and it is stripped with the rest of the at-rules below.
  const tokens = new Map<string, string>();
  for (const declaration of /:root\{([^}]*)\}/.exec(sheet)![1]!.split(";")) {
    const named = /^\s*--([\w-]+):\s*(#[0-9a-f]{6})$/i.exec(declaration);
    if (named) tokens.set(named[1]!, named[2]!);
  }
  // Print re-inks the whole palette and forced-colors hands it to the reader,
  // so neither answers to a ratio measured against --bg.
  const screen = sheet
    .replace(/@(?:media|supports|keyframes)[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, "")
    .replace(/@font-face\{[^}]*\}/g, "");
  const bg = tokens.get("bg")!;
  const roles: { selector: string; token: string; ratio: number }[] = [];
  for (const rule of screen.split("}")) {
    const brace = rule.indexOf("{");
    if (brace < 0) continue;
    const selector = rule.slice(0, brace).trim();
    const colour = /(?:^|;)\s*color:\s*([^;]+)/.exec(rule.slice(brace + 1))?.[1]?.trim();
    if (!colour) continue;
    const token = /^var\(--([\w-]+)\)$/.exec(colour)?.[1];
    const hex = token ? tokens.get(token) : /^#[0-9a-f]{6}$/i.test(colour) ? colour : undefined;
    // A colour this cannot resolve is a syntax the sweep has gone blind to,
    // which is a failure and never a quiet skip.
    expect(hex, `${selector} sets color:${colour}, which this sweep cannot resolve`).toBeDefined();
    roles.push({ selector, token: token ? `--${token}` : colour, ratio: contrast(hex!, bg) });
  }
  return roles;
}

describe("buildSite", () => {
  it("renders an index newest-first and a page per digest", () => {
    digest("2026-07-03", "## Section\n\n- [story](https://example.com/a) why it matters");
    digest("2026-07-04", "## Later\n\ncontent");
    const { pages } = buildSite(root, out);
    expect(pages).toBe(3);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index.indexOf("2026-07-04")).toBeLessThan(index.indexOf("2026-07-03"));
    expect(index).toContain('href="2026-07-04.html"');
    expect(index).toContain("top story of 2026-07-03");
    const day = readFileSync(join(out, "2026-07-03.html"), "utf8");
    expect(day).toContain('<h2 id="section">Section</h2>');
    expect(day).toContain('href="https://example.com/a"');
    expect(day).toContain("The day\u2019s tech, sifted: 2026-07-03");
  });

  // The title and the description are display strings on four surfaces each,
  // and a page that sets its prose typographically and its heading in primes
  // prints two styles of the same mark. So the substitution happens once, on
  // the way out of the frontmatter, and this asks every surface for it.
  it("sets the title and the description in the face's own quotes everywhere they display", () => {
    writeFileSync(
      join(root, "digests", "2026-07-04.md"),
      `---\ntitle: "The day's tech, sifted: 2026-07-04"\ndescription: "Nvidia's board calls it \\"code red\\""\ndate: "2026-07-04"\n---\n\nit's a ==\"big\"== day [for the board](https://e.com/a)\n`,
    );
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain("<h1>The day\u2019s tech, sifted: 2026-07-04</h1>");
    expect(day).toContain('<meta property="og:title" content="The day\u2019s tech, sifted: 2026-07-04">');
    expect(day).toContain("Nvidia\u2019s board calls it \u201ccode red\u201d");
    const prose = day.slice(day.indexOf('<div class="prose">'), day.indexOf("</article>"));
    expect(prose).toContain("it\u2019s a ");
    expect(prose).toContain('<mark class="pen pen-u">\u201cbig\u201d</mark>');
    expect(prose).not.toContain("&#39;");
    expect(prose).not.toContain("&quot;");
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain("Nvidia\u2019s board calls it \u201ccode red\u201d");
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    expect(feed).toContain("The day\u2019s tech, sifted: 2026-07-04");
    expect(feed).toContain("Nvidia\u2019s board calls it \u201ccode red\u201d");
    // digests/ keeps the characters the agent committed: latest.json hashes
    // the file, so a reader's notification fires on the digest changing and
    // never on a deploy.
    expect(readFileSync(join(root, "digests", "2026-07-04.md"), "utf8")).not.toMatch(
      /[\u2018\u2019\u201c\u201d]/,
    );
  });

  // The hero links its own description; the rows under it have to as well, or
  // the sentence a reader is looking at is the one part of the row that is not
  // the link. Asserted on the dom rather than on the string, since the only
  // thing that matters is which element the paragraph sits inside.
  it("makes every archived row's description part of its link", () => {
    for (const day of ["2026-07-02", "2026-07-03", "2026-07-04"]) digest(day, "body");
    buildSite(root, out);
    const $ = load(readFileSync(join(out, "index.html"), "utf8"));
    const rows = $(".days li");
    expect(rows.length).toBe(2);
    rows.each((_, li) => {
      expect($(li).find("a p.meta").length).toBe(1);
      expect($(li).children("p.meta").length).toBe(0);
    });
    expect($("a.hero p.desc").length).toBe(1);
  });

  it("escapes raw html instead of rendering it", () => {
    digest("2026-07-04", "hello <script>alert(1)</script> world");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).not.toContain("<script>alert");
    expect(day).toContain("&lt;script&gt;");
  });

  it("renders an empty state when there are no digests", () => {
    const { pages } = buildSite(root, out);
    expect(pages).toBe(1);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain("nothing sifted yet");
  });

  // The archive is a rolling month, so days leave it, and a build that writes
  // into the previous build's output leaves their pages behind: served under
  // urls the index, the sitemap, the feed and the pager have all stopped
  // naming. Asserted as the invariant rather than as the symptom, by building
  // the same tree twice in two ways: into a directory a wider archive already
  // filled, and into a fresh one. The two have to come out identical, which
  // is the whole of "the built tree is a function of digests/ and public/".
  it("builds the same tree whether or not a wider archive built here first", () => {
    for (const day of ["2026-07-02", "2026-07-03", "2026-07-04"]) digest(day, "body");
    buildSite(root, out);
    expect(readdirSync(out).filter((f) => /^\d{4}-\d{2}-\d{2}\.html$/.test(f)).length).toBe(3);

    rmSync(join(root, "digests", "2026-07-02.md"));
    const { pages } = buildSite(root, out);
    const fresh = join(root, "fresh");
    buildSite(root, fresh);

    expect(pages).toBe(3);
    const tree = (d: string) =>
      readdirSync(d)
        .sort()
        .map((f) => `${f} ${readFileSync(join(d, f), "utf8").length}`);
    expect(tree(out)).toEqual(tree(fresh));
    expect(readdirSync(out)).not.toContain("2026-07-02.html");
    expect(readdirSync(out).filter((f) => /^\d{4}-\d{2}-\d{2}\.html$/.test(f)).length).toBe(2);
  });

  it("gives the index a today slot that redirects or reports the next drop", () => {
    digest("2026-07-03", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('<section id="today" class="today-note" hidden></section>');
    expect(index).toContain('timeZone: "Europe/Oslo"');
    expect(index).toContain("location.replace");
    expect(index).toContain("dropAt(4, 45)");
    expect(index).toContain("dropAt(16, 45)");
    expect(index).toContain('"around " + AM_NEXT + " tomorrow"');
    const day = readFileSync(join(out, "2026-07-03.html"), "utf8");
    expect(day).not.toContain('id="today"');
  });

  // The two drop labels are Oslo wall clock, and Oslo moves an hour twice a
  // year while the built html sits still; they have to come from the UTC
  // schedule at view time, not from a literal baked in at build time.
  it("derives the drop times from the UTC schedule, so they hold across DST", () => {
    const read = () => new Function(`${DROP_TIMES}\nreturn [AM, PM, AM_NEXT];`)() as string[];
    vi.useFakeTimers();

    vi.setSystemTime(new Date("2026-09-09T08:00:00Z"));
    expect(read()).toEqual(["06:45", "18:45", "06:45"]);

    vi.setSystemTime(new Date("2026-12-15T08:00:00Z"));
    expect(read()).toEqual(["05:45", "17:45", "05:45"]);

    // Europe/Oslo leaves CEST on 2026-10-25: that evening, tomorrow's
    // morning drop is an hour earlier than today's was.
    vi.setSystemTime(new Date("2026-10-24T19:00:00Z"));
    expect(read()).toEqual(["06:45", "18:45", "05:45"]);
  });

  // The countdown is prose, so one hour is "an hour", not "1 hours". The
  // rounded hour is 1 for every gap from 61 to 89 minutes, which is the
  // half-hour before 17:45 Oslo on every morning-half day.
  it("counts the hours to the evening drop in words, one of them singular", () => {
    const timeLeft = new Function(`${TIME_LEFT}\nreturn timeLeft;`)() as (left: number) => string;
    expect(timeLeft(720)).toBe("in about 12 hours");
    expect(timeLeft(90)).toBe("in about 2 hours");
    expect(timeLeft(89)).toBe("in about an hour");
    expect(timeLeft(61)).toBe("in about an hour");
    expect(timeLeft(60)).toBe("in under an hour");
    expect(timeLeft(1)).toBe("in under an hour");
  });

  // Collapsing the note out of the flow above the digest moves `.prose` up
  // 169px, 0.1220 of layout shift at 390px wide, so it may only happen once
  // the note is off screen: there the browser (or the rAF below it) takes the
  // same 169px off the scroll offset and nothing a reader is looking at
  // moves. The gate is that invariant: the note never leaves the flow while
  // any of it is on screen.
  it("retires the half-day note only once it is scrolled out of view", () => {
    const retireWhenPast = new Function(
      `${RETIRE_NOTE}\nreturn retireWhenPast;`,
    )() as (slot: unknown, w: unknown) => void;

    // `scrolledWith` is the page's scroll-behavior as the scroll was taken,
    // which is the whole of what the fix asserts: the subtraction has to be a
    // jump, and page.ts's html{scroll-behavior:smooth} would otherwise animate
    // it over ~190ms and hand the reader the shift this gate removes.
    const fakes = (bottom: number, scrollY = 0, scrollBehavior = "") => {
      const slot = { hidden: false, offsetHeight: 147, bottom, getBoundingClientRect: () => ({ bottom: slot.bottom }) };
      const root = { style: { scrollBehavior } };
      const w = {
        scrollY,
        root,
        document: { documentElement: root },
        frames: [] as (() => void)[],
        handlers: [] as (() => void)[],
        scrolledTo: null as number | null,
        scrolledWith: null as string | null,
        getComputedStyle: () => ({ marginTop: "22.4px" }),
        requestAnimationFrame: (fn: () => void) => w.frames.push(fn),
        scrollTo: (_x: number, y: number) => {
          w.scrolledTo = y;
          w.scrolledWith = root.style.scrollBehavior;
        },
        addEventListener: (_type: string, fn: () => void) => w.handlers.push(fn),
        removeEventListener: (_type: string, fn: () => void) => {
          w.handlers = w.handlers.filter((h) => h !== fn);
        },
      };
      return { slot, w, root };
    };

    // Already past the top edge: collapsed, and the vacated box (its height
    // plus its own margin) comes off the scroll offset in the frame before
    // the paint, so the line under the reader's eye does not move.
    const past = fakes(-1, 400);
    retireWhenPast(past.slot, past.w);
    expect(past.slot.hidden).toBe(true);
    expect(past.w.handlers).toHaveLength(0);
    expect(past.w.frames).toHaveLength(1);
    past.w.frames[0]!();
    expect(past.w.scrolledTo).toBe(400 - (147 + 22.4));
    expect(past.w.scrolledWith).toBe("auto");
    // And the page gets its own scrolling back, as it was found: the
    // suspension covers one scroll, not the rest of the reader's visit.
    expect(past.root.style.scrollBehavior).toBe("");

    // An inline value already on the root is restored rather than cleared.
    const inline = fakes(-1, 400, "smooth");
    retireWhenPast(inline.slot, inline.w);
    inline.w.frames[0]!();
    expect(inline.w.scrolledWith).toBe("auto");
    expect(inline.root.style.scrollBehavior).toBe("smooth");

    // Scroll anchoring got there first: no second subtraction, and nothing
    // touched on the root either.
    const anchored = fakes(-1, 400);
    retireWhenPast(anchored.slot, anchored.w);
    anchored.w.scrollY = 231;
    anchored.w.frames[0]!();
    expect(anchored.w.scrolledTo).toBeNull();
    expect(anchored.w.scrolledWith).toBeNull();
    expect(anchored.root.style.scrollBehavior).toBe("");

    // On screen, and its exact bottom edge counts as on screen: nothing is
    // collapsed and a scroll listener waits. A scroll that leaves any of the
    // note showing collapses nothing; the one that clears it retires the note
    // and takes the listener with it.
    const onScreen = fakes(409);
    retireWhenPast(onScreen.slot, onScreen.w);
    expect(onScreen.slot.hidden).toBe(false);
    expect(onScreen.w.handlers).toHaveLength(1);

    onScreen.slot.bottom = 0.5;
    onScreen.w.scrollY = 408;
    onScreen.w.handlers[0]!();
    expect(onScreen.slot.hidden).toBe(false);
    expect(onScreen.w.handlers).toHaveLength(1);

    onScreen.slot.bottom = -0.5;
    onScreen.w.scrollY = 409;
    onScreen.w.handlers[0]!();
    expect(onScreen.slot.hidden).toBe(true);
    expect(onScreen.w.handlers).toHaveLength(0);
    onScreen.w.frames[0]!();
    expect(onScreen.w.scrolledTo).toBe(409 - (147 + 22.4));
    expect(onScreen.w.scrolledWith).toBe("auto");
    expect(onScreen.root.style.scrollBehavior).toBe("");
  });

  // Both ways out of the note go through the gate above. A reduced-motion
  // reader skips the drain bar and nothing else: collapsing the note while it
  // is on screen is the 0.1227 shift (390px) #335 removed, and handing it to
  // the reader who asked for less movement is the one branch that still did.
  it("retires the subscribed reader's note on scroll in both motion modes", () => {
    const retireForSubscriber = new Function(
      `${RETIRE_NOTE}${RETIRE_FOR_SUBSCRIBER}\nreturn retireForSubscriber;`,
    )() as (slot: unknown, w: unknown, reduced: boolean) => void;

    // On screen, which is where a reader who has just opened the page is.
    const fakes = () => {
      const slot = {
        hidden: false,
        offsetHeight: 147,
        bottom: 409,
        classes: [] as string[],
        classList: { add: (c: string) => slot.classes.push(c) },
        getBoundingClientRect: () => ({ bottom: slot.bottom }),
      };
      const w = {
        scrollY: 0,
        frames: [] as (() => void)[],
        handlers: [] as (() => void)[],
        timers: [] as { fn: () => void; ms: number }[],
        getComputedStyle: () => ({ marginTop: "22.4px" }),
        requestAnimationFrame: (fn: () => void) => w.frames.push(fn),
        scrollTo: () => {},
        setTimeout: (fn: () => void, ms: number) => w.timers.push({ fn, ms }),
        addEventListener: (_type: string, fn: () => void) => w.handlers.push(fn),
        removeEventListener: (_type: string, fn: () => void) => {
          w.handlers = w.handlers.filter((h) => h !== fn);
        },
      };
      return { slot, w };
    };

    // Reduced motion: no drain class, no timer, and the note stays in the
    // flow with a scroll listener holding it there.
    const quiet = fakes();
    retireForSubscriber(quiet.slot, quiet.w, true);
    expect(quiet.slot.classes).toEqual([]);
    expect(quiet.w.timers).toHaveLength(0);
    expect(quiet.slot.hidden).toBe(false);
    expect(quiet.w.handlers).toHaveLength(1);
    quiet.slot.bottom = -0.5;
    quiet.w.scrollY = 409;
    quiet.w.handlers[0]!();
    expect(quiet.slot.hidden).toBe(true);

    // No preference: the drain bar runs first and the note is still in the
    // flow until the timer arms the same gate.
    const animated = fakes();
    retireForSubscriber(animated.slot, animated.w, false);
    expect(animated.slot.classes).toEqual(["draining"]);
    expect(animated.w.timers.map((t) => t.ms)).toEqual([6200]);
    expect(animated.w.handlers).toHaveLength(0);
    expect(animated.slot.hidden).toBe(false);
    animated.w.timers[0]!.fn();
    expect(animated.w.handlers).toHaveLength(1);
    expect(animated.slot.hidden).toBe(false);
    animated.slot.bottom = -0.5;
    animated.w.scrollY = 409;
    animated.w.handlers[0]!();
    expect(animated.slot.hidden).toBe(true);
  });

  it("carries the byline backlink and a github link in a shared footer", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const byline = '<span class="byline">by <a href="https://yasint.dev" data-backlink>yasin</a></span>';
    const index = readFileSync(join(out, "index.html"), "utf8");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(index).toContain("sift<span class=\"dot\">.</span></h1>");
    expect(day.indexOf(byline)).toBeGreaterThan(day.indexOf("</article>"));
    for (const html of [index, day]) {
      expect(html).toContain('class="foot"');
      expect(html).toContain(byline);
      expect(html).not.toContain('class="gh"');
      expect(html).toContain('class="foot-note"');
      expect(html).toContain('href="https://github.com/yasinmiran/sift/blob/main/AGENTS.md"');
      expect(html.indexOf('class="foot"')).toBeGreaterThan(html.indexOf("<h1>"));
      expect(html).toContain('sessionStorage.setItem("sift-from"');
      expect(html).toContain('"https://yasint.dev" + back');
    }
  });

  it("counts views via goatcounter and shows them on day pages only", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    for (const html of [index, day]) {
      expect(html).toContain('data-goatcounter="https://yasin.goatcounter.com/count"');
      expect(html).toContain("gc.zgo.at/count.js");
    }
    expect(day).toContain('id="views"');
    expect(day).toContain("yasin.goatcounter.com/counter/");
    expect(index).not.toContain('id="views"');
    // A page with one recorded view reads "1 view". The counter's own text is
    // written in the browser, so this pins the branch the script carries.
    expect(day).toContain('(n === "1" ? " view" : " views")');
  });

  it("emits seo head tags, sitemap, robots and copies public assets", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    mkdirSync(join(root, "public", "favicons"), { recursive: true });
    writeFileSync(join(root, "public", "favicons", "favicon.svg"), "<svg/>");
    buildSite(root, out);

    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('<link rel="canonical" href="https://sift.yasint.dev/">');
    expect(index).toContain('<meta property="og:type" content="website">');
    expect(index).toContain('<meta name="description"');
    expect(index).toContain('href="/favicons/favicon.svg"');
    expect(index).toContain('<meta property="og:image" content="https://sift.yasint.dev/og.png">');
    expect(index).toContain('<meta property="og:image:width" content="1200">');
    expect(index).toContain('<meta property="og:image:height" content="630">');
    expect(index).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(index).toContain('<meta name="twitter:image" content="https://sift.yasint.dev/og.png">');

    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('<link rel="canonical" href="https://sift.yasint.dev/2026-07-04.html">');
    expect(day).toContain('<meta property="og:type" content="article">');
    expect(day).toContain('content="top story of 2026-07-04"');

    expect(readFileSync(join(out, "favicons", "favicon.svg"), "utf8")).toBe("<svg/>");

    const map = readFileSync(join(out, "sitemap.xml"), "utf8");
    expect(map).toContain("<loc>https://sift.yasint.dev/</loc>");
    expect(map).toContain("<loc>https://sift.yasint.dev/2026-07-03.html</loc>");
    expect(map).not.toContain("404");
    expect(readFileSync(join(out, "robots.txt"), "utf8")).toContain(
      "Sitemap: https://sift.yasint.dev/sitemap.xml",
    );
  });

  it("loads the webfont stylesheet without blocking the first paint", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);

    for (const file of ["index.html", "2026-07-04.html", "404.html"]) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html).toContain('<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?');
      expect(html).toContain("onload=\"this.rel='stylesheet'\"");
      // The only stylesheet link left is the noscript fallback; a bare one
      // outside it would put the third-party request back in front of paint.
      expect(html).toContain('<noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?');
      expect(html.match(/<link rel="stylesheet"/g)).toHaveLength(1);
    }
  });

  // The preload flip above buys the first paint and bills it as reflow: the
  // prose paints in the fallback and re-wraps when Karla lands, 137 to 330px
  // of movement on 16 of 16 day page readings before the metrics-matched
  // faces. So the stack has to name the fallback ahead of the generic
  // families, every face has to carry the four descriptors that make it
  // measure like Karla, and bold needs a face of its own: one face answers
  // weight 700 with the regular glyphs, which neither looks bold nor wraps
  // like bold.
  it("gives the fallback text karla's metrics so the swap re-wraps nothing", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);

    for (const file of ["index.html", "2026-07-04.html", "404.html"]) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html).toContain('font:400 1rem/1.6 "Karla","Karla fallback",ui-sans-serif');
      const faces = [...html.matchAll(/@font-face\{([^}]*)\}/g)]
        .map((m) => m[1]!)
        .filter((face) => face.includes('font-family:"Karla fallback"'));
      expect(faces.length, `${file}: no metrics-matched fallback face`).toBeGreaterThan(0);
      for (const face of faces) {
        expect(face, `${file}: fallback face loads something other than a local font`).toMatch(
          /src:local\(/,
        );
        for (const descriptor of [
          "size-adjust",
          "ascent-override",
          "descent-override",
          "line-gap-override",
        ]) {
          expect(face, `${file}: fallback face without ${descriptor}`).toContain(`${descriptor}:`);
        }
        // The prose sets its quotes typographically, so they are inside the
        // range the metrics-matched face answers: a character it declines
        // paints from the unscaled system face and re-wraps when Karla lands.
        expect(face, `${file}: fallback face declines the typographic quotes`).toContain(
          "U+2018-201D",
        );
      }
      expect(
        faces.some((face) => face.includes("font-weight:700")),
        `${file}: no bold fallback face, so strong text renders at 400 until karla lands`,
      ).toBe(true);
    }
  });

  it("renders pen marks on day pages with the hand-drawn styles", () => {
    digest("2026-07-04", "a ==big deal== and ((circled)) figure");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('<mark class="pen pen-u">big deal</mark>');
    expect(day).toContain('<mark class="pen pen-o">circled</mark>');
    expect(day).toContain("mark.pen{");
    expect(day).toContain(".pen-u{");
    expect(day).toContain(".pen-o{");
  });

  // The documents a pen mark can reach, and the two it cannot: the marks are
  // rendered by renderMarkdown into a day page's .prose and nowhere else.
  const MARKED = ["2026-07-04.html"];
  const UNMARKED = ["index.html", "404.html"];

  // The rest of DAY_CSS travels the same way the marks do. `.prose` dresses
  // what renderMarkdown emits and `.pager` the nav under it, so the two
  // documents that are not day pages were carrying both families dead: the
  // whole block is 2,274 raw bytes a page, 6.7% of index.html and 21.7% of
  // 404.html, the page github serves for every missing path (#540).
  it("ships the prose and pager rules to day pages and to nothing else", () => {
    digest("2026-07-04", "## Section\n\n- [story](https://example.com/a) why");
    buildSite(root, out);
    for (const file of MARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: no .prose rules for the digest it renders`).toContain(".prose{");
      expect(html, `${file}: no .pager rules for the nav it builds`).toContain(".pager{");
      // Source order is the whole of the tie-break against the chrome's note
      // and against print, so both ends are pinned rather than commented.
      expect(html.indexOf(".today-note{"), `${file}: the day block outruns the chrome's note`)
        .toBeLessThan(html.indexOf(".prose{"));
      expect(html.indexOf(".pager{"), `${file}: the day block outruns the print block`)
        .toBeLessThan(html.indexOf("@media print{"));
    }
    for (const file of UNMARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: ships .prose and has no prose`).not.toContain(".prose{");
      expect(html, `${file}: ships .pager and has no pager`).not.toContain(".pager{");
    }
  });

  // The masthead is the other direction of the same split: .head, .dot and
  // .tag dress the header the index and 404.html build, and those two are
  // written in build.ts and not-found.ts with nothing adding them at runtime,
  // so a day page can never hold one. In the shared chrome the three rules
  // were 178 raw bytes on all 34 documents and an element on 2, which is
  // 5,696 bytes across the 32 day pages (#544). UNMARKED is exactly the pair
  // that builds a masthead, so the same list drives both halves here.
  it("ships the masthead rules to the two pages that build one and to nothing else", () => {
    digest("2026-07-04", "## Section\n\n- [story](https://example.com/a) why");
    buildSite(root, out);
    for (const file of UNMARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: builds a masthead and declares no .head rule`).toContain(".head{");
      expect(html, `${file}: builds a masthead and declares no .tag rule`).toContain(".tag{");
      expect(html, `${file}: builds a masthead and declares no .dot rule`).toContain(".dot{");
      // The markup the rules answer, so a page cannot pass by shipping the
      // sheet for a header it stopped building.
      expect(html, `${file}: declares the masthead sheet and renders no masthead`).toContain(
        '<header class="head">',
      );
      // h1 stays in the shared chrome (every day page sets one), so the
      // masthead block arriving later than it has to change nothing: both
      // rules are single-class against a type selector and name no property
      // in common. Pinned as order rather than as a comment.
      expect(html.indexOf("h1{font-family:"), `${file}: the masthead block outruns h1`).toBeLessThan(
        html.indexOf(".head{"),
      );
      expect(html.indexOf(".head{"), `${file}: the masthead block outruns the print block`)
        .toBeLessThan(html.indexOf("@media print{"));
    }
    for (const file of MARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: ships .head and builds no masthead`).not.toContain(".head{");
      expect(html, `${file}: ships .tag and builds no masthead`).not.toContain(".tag{");
      expect(html, `${file}: ships .dot and builds no masthead`).not.toContain(".dot{");
      expect(html, `${file}: renders a masthead a day page has no rules for`).not.toContain(
        'class="head"',
      );
    }
  });

  // A mark that wraps is still one mark. box-decoration-break's initial
  // `slice` lays the background out once across the whole inline box and
  // gives each line the piece that falls in it: 8 of the month's 39 marks
  // wrap at 320px and 3 still do at 1280, and the circle is the loud case,
  // half an ellipse around "three" and the other half around "million lines".
  // The declaration goes on mark.pen, the rule both kinds already share, so
  // the underline and the circle cannot drift apart; it is also what closes
  // the print and forced-colors border, which slice draws at the two ends of
  // the box rather than around each fragment.
  //
  // #540 moved the three pen rules out of the chrome and into DAY_CSS, so the
  // documents that declare them are the day pages, the only ones that can
  // carry a mark. MARKED and UNMARKED below are that split: every assertion
  // this file made about the rule still runs, on the pages that have it, and
  // the two that no longer do are checked for not having it rather than
  // dropped from the sweep.
  it("gives a wrapped pen mark the whole scribble on every line it takes", () => {
    digest("2026-07-04", "a ==big deal== and ((circled)) figure");
    buildSite(root, out);
    for (const file of MARKED) {
      const html = readFileSync(join(out, file), "utf8");
      const shared = /mark\.pen\{([^}]*)\}/.exec(html)?.[1];
      expect(shared, `${file}: no shared mark.pen rule`).toBeDefined();
      // Safari still wants the prefix, so both spellings or neither.
      expect(shared, `${file}: mark.pen does not clone its decoration`).toContain(
        "box-decoration-break:clone",
      );
      expect(shared, `${file}: mark.pen is unprefixed only; safari keeps slicing`).toContain(
        "-webkit-box-decoration-break:clone",
      );
      // And nothing downstream takes it back: a later rule on either class,
      // on .prose or in the off-screen block would re-slice the mark without
      // a line of this file changing.
      expect(html, `${file}: something sets box-decoration-break back`).not.toMatch(
        /box-decoration-break:(?!clone)/,
      );
    }
    for (const file of UNMARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: ships mark.pen and has no mark to wear it`).not.toMatch(/mark\.pen\{/);
    }
  });

  // Clone keeps the underline whole on every line it takes, and that is the
  // wrong answer for a closed shape: a cloned ellipse at background-size
  // 100% 100% is drawn complete around each fragment, so one circled phrase
  // reads as two ovals around two half-phrases (and the print fallback as two
  // pills). An inline-block is a single box however many lines its text
  // takes, so the ellipse is drawn once around the wrapped phrase and clone
  // never has to decide. The cap is the other half: nowrap bought the same
  // one ellipse by refusing the break, and a circle that cannot break runs
  // off the page the moment a reader enlarges text (11-21's 30-character
  // circle left the viewport at 150% text zoom and took the document to
  // 576px inside 320px at 200%). The scribble keeps wrapping and keeps
  // clone, which is why this rides .pen-o and not mark.pen.
  it("keeps a circled phrase in one box so its ellipse is drawn once", () => {
    digest("2026-07-04", "a ==big deal== and ((circled)) figure");
    buildSite(root, out);
    for (const file of MARKED) {
      const html = readFileSync(join(out, file), "utf8");
      const circle = /\.pen-o\{([^}]*)\}/.exec(html)?.[1];
      expect(circle, `${file}: no .pen-o rule`).toBeDefined();
      expect(circle, `${file}: a fragmented circle is drawn twice`).toContain("display:inline-block");
      expect(circle, `${file}: a circle that cannot break scrolls the page`).toContain("max-width:100%");
      // Refusing the break is what the cap replaces: it is what put the
      // phrase outside the viewport under text zoom in the first place.
      expect(circle, `${file}: the circle refuses to break again`).not.toContain("nowrap");
      // The scribble is cloned onto each line and reads right there, so it
      // keeps breaking: boxing it would push a long underline into the
      // gutter for nothing.
      const scribble = /\.pen-u\{([^}]*)\}/.exec(html)?.[1];
      expect(scribble, `${file}: no .pen-u rule`).toBeDefined();
      expect(scribble, `${file}: the underline should still wrap`).not.toContain("display:inline-block");
      // And nothing downstream takes the box or the cap back off.
      expect(html, `${file}: something unboxes the circle again`).not.toMatch(
        /\.pen-o\{[^}]*display:(?!inline-block)/,
      );
      expect(html, `${file}: something uncaps the circle again`).not.toMatch(
        /\.pen-o\{[^}]*max-width:(?!100%)/,
      );
    }
    for (const file of UNMARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: ships the pen rules and has no mark to wear them`).not.toMatch(
        /\.pen-[uo]\{/,
      );
    }
  });

  // A pen mark is a background image and nothing else, so both surfaces that
  // drop backgrounds (chrome prints them off by default, forced-colors
  // repaints to the reader's two colours) render the day's one marked phrase
  // as ordinary text. The fallback has to reach both media and has to carry
  // ink of its own, not merely clear the image it cannot paint.
  it("gives the pen marks ink that survives print and forced colors", () => {
    digest("2026-07-04", "a ==big deal== and ((circled)) figure");
    buildSite(root, out);
    for (const file of MARKED) {
      const html = readFileSync(join(out, file), "utf8");
      const block = /@media print,\(forced-colors:active\)\{([^]*?)\n\}/.exec(html);
      expect(block, `${file}: no off-screen block for the pen marks`).not.toBeNull();
      const css = block?.[1] ?? "";
      for (const cls of ["pen-u", "pen-o"]) {
        const rule = new RegExp(`\\.${cls}\\{([^}]*)\\}`).exec(css)?.[1];
        expect(rule, `${file}: .${cls} has no off-screen fallback`).toBeDefined();
        expect(rule, `${file}: .${cls} keeps a background image where it cannot paint`).toContain(
          "background-image:none",
        );
        expect(rule, `${file}: .${cls} drops the scribble and draws nothing in its place`).toMatch(
          /border[^:]*:[^;]*currentColor/,
        );
      }
      // The fallback has to arrive after the backgrounds it blanks, which is
      // an ordering DAY_CSS now owns end to end rather than the chrome.
      expect(
        html.indexOf(".pen-u{background-image:url"),
        `${file}: the off-screen fallback lands before the ink it blanks`,
      ).toBeLessThan(html.indexOf("@media print,(forced-colors:active){"));
    }
    for (const file of UNMARKED) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file}: ships the off-screen pen block with no pen`).not.toContain(
        "@media print,(forced-colors:active){",
      );
    }
  });

  it("lets a bare url in the prose break rather than widen the page", () => {
    digest(
      "2026-07-04",
      "Android 17 ships without an AOSP release (https://grapheneos.social/@GrapheneOS/117282080803799576) and the room noticed.",
    );
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    // Both halves matter. A bare url has to reach the page as an anchor, since
    // the wrap rule inherits from body down to it; and the anchor has to be
    // allowed to break mid-token, since a url offers no break opportunity at
    // / or . and 515px of unbreakable link text widens the whole page on a
    // 375px screen.
    expect(day).toContain(
      '<a href="https://grapheneos.social/@GrapheneOS/117282080803799576">https://grapheneos.social/@GrapheneOS/117282080803799576</a>',
    );
    expect(day).toMatch(/\bbody\{[^}]*overflow-wrap:break-word/);
  });

  it("breaks an over-long word in the digest's own text, not only in its links", () => {
    digest(
      "2026-07-04",
      "**Superintelligence**: a word no wider than the measure, and a BleepingComputer one that is.",
    );
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    const index = readFileSync(join(out, "index.html"), "utf8");

    // The declaration lives on body, not on a prose rule, and that placement
    // is the test. A digest's words reach three surfaces: the day page prose,
    // the hero description and an older row's. At 320px with the text at
    // 200%, 11 of the archive's 32 day pages overflowed on one unbreakable
    // word (30.5px at the widest) while the index, whose descriptions no rule
    // covered at all, was one long product name away from the same thing.
    expect(day).toMatch(/\bbody\{[^}]*overflow-wrap:break-word/);
    expect(day).not.toMatch(/\.prose[ a-z-]*\{[^}]*overflow-wrap/);
    expect(day).toContain("BleepingComputer");
    expect(index).toContain("top story of 2026-07-04");

    // And nothing downstream hands the measure back: a later rule setting
    // overflow-wrap or word-break on any of those surfaces would inherit over
    // the body declaration without a line of this file changing.
    expect(day).not.toMatch(/overflow-wrap:(?!break-word)/);
    expect(day).not.toMatch(/word-break:/);
  });

  it("emits structured data for the site and each day", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('<script type="application/ld+json">');
    expect(index).toContain('"@type":"WebSite"');
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('"@type":"NewsArticle"');
    expect(day).toContain('"datePublished":"2026-07-04T04:34:00Z"');
    expect(day).toContain('"headline":"The day\u2019s tech, sifted: 2026-07-04"');
    expect(day).toContain('<meta property="article:published_time" content="2026-07-04T04:34:00Z">');
    expect(index).not.toContain("article:published_time");
  });

  it("dates a day by the drop it belongs to, the same instant the feed publishes", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    // The morning drop, said twice in one build: rss as an http-date, the
    // structured data as the same instant in ISO 8601.
    expect(feed).toContain("<pubDate>Sat, 04 Jul 2026 04:34:00 GMT</pubDate>");
    expect(day).toContain('"datePublished":"2026-07-04T04:34:00Z"');
    // No carousel at all, so nothing claims the page changed after it.
    expect(day).toContain('"dateModified":"2026-07-04T04:34:00Z"');
    expect(day).not.toContain("article:modified_time");
  });

  it("carries the evening drop as dateModified once the day has a pm carousel", () => {
    digest("2026-07-04", "body");
    slides("2026-07-04", ["am", "pm"]);
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('"datePublished":"2026-07-04T04:34:00Z"');
    expect(day).toContain('"dateModified":"2026-07-04T16:34:00Z"');
    expect(day).toContain('<meta property="article:modified_time" content="2026-07-04T16:34:00Z">');
  });

  it("dates a pm-only day by the evening drop it was published at", () => {
    // A day whose morning run was skipped gets its single post as pm and
    // never gets an am retroactively (AGENTS.md), so it went up once, in the
    // evening, and was not rewritten afterwards.
    digest("2026-07-04", "body");
    slides("2026-07-04", ["pm"]);
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('"datePublished":"2026-07-04T16:34:00Z"');
    expect(day).toContain('"dateModified":"2026-07-04T16:34:00Z"');
    expect(day).toContain('<meta property="article:published_time" content="2026-07-04T16:34:00Z">');
    expect(day).not.toContain("article:modified_time");
  });

  it("builds the page anyway when the day's carousel is unreadable", () => {
    digest("2026-07-04", "body");
    mkdirSync(join(root, "data", "slides"), { recursive: true });
    writeFileSync(join(root, "data", "slides", "2026-07-04.json"), "{ not json");
    expect(() => buildSite(root, out)).not.toThrow();
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    // Falls back to the morning drop; the broken file is verify.ts's to report.
    expect(day).toContain('"dateModified":"2026-07-04T04:34:00Z"');
  });

  it("moves the sitemap's lastmod to the evening drop when the day was rewritten", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    slides("2026-07-04", ["am", "pm"]);
    buildSite(root, out);
    const map = readFileSync(join(out, "sitemap.xml"), "utf8");
    // lastmod is the recrawl signal, so the rewritten day has to carry the
    // instant it was rewritten at, and the index with it — its hero is that
    // day's description. The day nobody touched keeps its morning drop.
    expect(map).toContain(
      "<loc>https://sift.yasint.dev/2026-07-04.html</loc><lastmod>2026-07-04T16:34:00Z</lastmod>",
    );
    expect(map).toContain("<loc>https://sift.yasint.dev/</loc><lastmod>2026-07-04T16:34:00Z</lastmod>");
    expect(map).toContain(
      "<loc>https://sift.yasint.dev/2026-07-03.html</loc><lastmod>2026-07-03T04:34:00Z</lastmod>",
    );
    // The same instant the page head states: one build, one answer.
    expect(readFileSync(join(out, "2026-07-04.html"), "utf8")).toContain(
      '"dateModified":"2026-07-04T16:34:00Z"',
    );
  });

  it("publishes a pm-only day in the feed at the drop it went up, not the morning one", () => {
    digest("2026-07-04", "body");
    slides("2026-07-04", ["pm"]);
    buildSite(root, out);
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(feed).toContain("<pubDate>Sat, 04 Jul 2026 16:34:00 GMT</pubDate>");
    expect(day).toContain('"datePublished":"2026-07-04T16:34:00Z"');
  });

  it("marks the evening rewrite in the feed without moving the day it went up", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    slides("2026-07-04", ["am", "pm"]);
    buildSite(root, out);
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    // The rewritten day keeps the instant it went up and says separately when
    // it last changed: the same two instants its page head carries.
    expect(feed).toContain(
      "<pubDate>Sat, 04 Jul 2026 04:34:00 GMT</pubDate>\n<atom:updated>2026-07-04T16:34:00Z</atom:updated>",
    );
    // The day nobody rewrote claims no update at all, so a reader is told
    // about the one that moved and nothing else.
    expect(feed).toContain("<pubDate>Fri, 03 Jul 2026 04:34:00 GMT</pubDate>\n</item>");
    expect(feed.match(/<atom:updated>/g)).toHaveLength(1);
    // The channel's own stamp is the newest day's last change, never the
    // build clock: rebuilding an unchanged archive rewrites nothing.
    expect(feed).toContain("<lastBuildDate>Sat, 04 Jul 2026 16:34:00 GMT</lastBuildDate>");
    buildSite(root, out);
    expect(readFileSync(join(out, "feed.xml"), "utf8")).toBe(feed);
  });

  it("claims no update for a day that was only ever published once", () => {
    // A pm-only day went up in the evening and was never rewritten, so its
    // publish and modified drops are the same instant and there is nothing
    // to tell a reader who already has it.
    digest("2026-07-04", "body");
    slides("2026-07-04", ["pm"]);
    buildSite(root, out);
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    expect(feed).not.toContain("<atom:updated>");
    expect(feed).toContain("<lastBuildDate>Sat, 04 Jul 2026 16:34:00 GMT</lastBuildDate>");
  });

  it("writes an rss feed and links it from every page", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    buildSite(root, out);
    const feed = readFileSync(join(out, "feed.xml"), "utf8");
    expect(feed).toContain("<rss version=\"2.0\"");
    expect(feed).toContain("<title>sift</title>");
    expect(feed).toContain("<link>https://sift.yasint.dev/2026-07-04.html</link>");
    expect(feed).toContain("top story of 2026-07-03");
    expect(feed.indexOf("2026-07-04.html")).toBeLessThan(feed.indexOf("2026-07-03.html"));
    expect(feed).toContain("04 Jul 2026");
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('<link rel="alternate" type="application/rss+xml" title="sift" href="/feed.xml">');
    expect(index).toContain('class="feed" href="/feed.xml"');
  });

  it("publishes latest.json carrying the newest day's digest hash", () => {
    digest("2026-07-03", "old body");
    digest("2026-07-04", "new body");
    buildSite(root, out);
    const latest = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
    expect(latest.day).toBe("2026-07-04");
    const raw = readFileSync(join(root, "digests", "2026-07-04.md"));
    expect(latest.digest).toBe(createHash("sha256").update(raw).digest("hex"));
  });

  it("writes a noindex 404 page that explains missing day pages", () => {
    digest("2026-07-03", "body");
    buildSite(root, out);
    const nf = readFileSync(join(out, "404.html"), "utf8");
    expect(nf).toContain('<meta name="robots" content="noindex">');
    expect(nf).toContain("nothing sifted here");
    expect(nf).toContain('href="/"');
    expect(nf).toContain('href="/favicons/favicon.svg"');
    expect(nf).toContain('timeZone: "Europe/Oslo"');
    expect(nf).toContain('"</strong> and <strong>" + PM + "</strong> Oslo time');
    expect(nf).toContain("https://github.com/yasinmiran/sift");
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).not.toContain('<meta name="robots" content="noindex">');
  });

  // A day page 404s forever once the rolling month passes it, and far more
  // urls are in that state than out of it (123 days published, 32 live). The
  // sentence those readers get has one link in it, so it has to land on the
  // day rather than on digests/, whose history is every ingest commit the
  // repo ever made.
  it("sends a rolled-out day to its own file history, not the folder's", () => {
    digest("2026-07-03", "body");
    buildSite(root, out);
    const nf = readFileSync(join(out, "404.html"), "utf8");
    expect(nf).toContain('commits/main/digests/" + day + ".md');
    expect(nf).not.toContain('commits/main/digests\\">');
  });

  it("links the web app manifest in the shell and ships it with the site", () => {
    digest("2026-07-04", "body");
    mkdirSync(join(root, "public"), { recursive: true });
    writeFileSync(join(root, "public", "manifest.webmanifest"), '{"name":"sift"}');
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(readFileSync(join(out, "manifest.webmanifest"), "utf8")).toContain('"name":"sift"');
  });

  it("emits a push-only service worker and registers it in the shell", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const sw = readFileSync(join(out, "sw.js"), "utf8");
    expect(sw).toContain('addEventListener("push"');
    expect(sw).toContain('addEventListener("notificationclick"');
    expect(sw).not.toContain('addEventListener("fetch"');
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('serviceWorker.register("/sw.js")');
  });

  it("registers the worker even where the reader's browser denies site data", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    // Storage answering: the arrival is remembered and the backlink returns
    // the reader to the page they left.
    expect(runShell(day, [])).toEqual({
      registered: ["/sw.js"],
      remembered: ["/notes"],
      href: "https://yasint.dev/earlier",
    });
    // Storage denied: the backlink quietly stays on yasint.dev's root, and
    // the worker still registers. notify.ts un-hides the bell only from
    // inside navigator.serviceWorker.ready, so losing this line loses push.
    expect(runShell(day, ["sessionStorage"])).toEqual({
      registered: ["/sw.js"],
      remembered: [],
      href: null,
    });
  });

  it("offers push notifications on the index only", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('id="notify"');
    expect(index).toContain("PushManager");
    expect(index).toContain("applicationServerKey");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).not.toContain('id="notify"');
    // The sheet follows the markup (#494). It did not: 18 rules dressing a
    // block only this page builds rode to all 33 day pages and 404.html,
    // 1,705 bytes and 386 gzipped apiece that no selector there can match.
    // The index's own sheet is unchanged by the move, which is what keeps
    // @media print's `.notify{display:none}` later than the flex it undoes.
    for (const sel of [".notify{", ".notify-btn", ".notify-hint", ".install-help", ".help-note{", "@keyframes spin{"]) {
      expect(index, `the index dresses its own bell: ${sel}`).toContain(sel);
      expect(day, `${sel} dresses nothing on a day page`).not.toContain(sel);
      expect(readFileSync(join(out, "404.html"), "utf8"), `${sel} dresses nothing on 404`).not.toContain(sel);
    }
  });

  it("sets the ios install path in a colour that passes AA", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    // The hint and the dialog's note are the only route to notifications for
    // a reader whose browser has no PushManager, so neither may sit on
    // --muted: 4.13:1 against --bg and 3.74:1 against the dialog's --surface,
    // both under AA's 4.5 at these sizes. The hint carries --body outright
    // rather than on :hover, which a touch-only device need never fire, and
    // the note inherits the dialog's --body by declaring no colour at all.
    expect(index).toMatch(/\.notify-hint\{[^}]*color:var\(--body\)/);
    expect(index).not.toMatch(/\.notify-hint\{[^}]*color:var\(--muted\)/);
    expect(index).toMatch(/\.install-help\{[^}]*color:var\(--body\)/);
    expect(index).toMatch(/\.help-note\{(?![^}]*color:)[^}]*\}/);
  });

  // #110 (open since 08-29) holds the decision on --muted chrome text, and the
  // repo has been answering it one selector at a time: #109 moved the footer
  // note --faint -> --muted, still under AA; #282 moved the ios install path
  // --muted -> --body; the pager's direction word was written --body from the
  // start with the reason in a comment. Between those runs nothing held the
  // line, and a gardener PR did put two more words on --muted with only a
  // reviewer to catch it. So the set is pinned here: a sixth role joining it
  // fails and names itself, and a role leaving it (the fix #110 is waiting on)
  // fails too, which is the point. Same shape as the palette pin in
  // test/contract.test.ts.
  //
  // Measured against --bg, the lenient direction: --surface is lighter, so the
  // same token only ever reads worse on it (--muted is 3.74 inside the install
  // dialog). AA's 4.5 is the threshold for normal-size text, and every role
  // below is 16px or smaller.
  it("holds the site's below-AA colour roles to the set #110 is open on", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    // The union of the two sheets the site ships, not the index alone: #540
    // moved the .prose rules to the day pages, so an index-only sweep would
    // stop seeing the two marker rows below and read as a clean result. The
    // set this pins is "the site's below-AA colour roles", and the site is
    // both documents; a role is counted once however many pages declare it.
    const roles = [...MARKED, "index.html"].flatMap((file) =>
      colourRoles(readFileSync(join(out, file), "utf8")),
    );
    const seen = new Set<string>();
    const site = roles.filter((role) => {
      const key = `${role.selector} ${role.token}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
    // A parse that stops matching would report an empty set and read as a
    // clean sweep, so the sweep states its own size first.
    expect(site.length, "the colour sweep read almost nothing; check the rule parse").toBeGreaterThan(30);
    const under = site
      .filter((role) => role.ratio < 4.5)
      .map((role) => `${role.selector} ${role.token} ${role.ratio.toFixed(2)}`)
      .sort();
    expect(under).toEqual(
      [
        // The four chrome rows #110 names, on every built page; its footer
        // row is two declarations, the note and the link inside it.
        ".tag --muted 4.13",
        ".meta --muted 4.13",
        ".byline --muted 4.13",
        ".foot-note --muted 4.13",
        ".foot-note a --muted 4.13",
        // The fifth, which the DOM-at-rest sweep could not see: the "installed"
        // chip and the bell's in-flight label are both visible text.
        '.notify-btn:disabled,.notify-btn[aria-disabled="true"] --muted 4.13',
        // Inherited and overridden: the block holds only buttons, and each one
        // declares its own colour, so nothing paints at 4.13 here.
        ".notify --muted 4.13",
        // No day in 32: no digest entry has used an ordered list, so the only
        // <ol> on the site is the install dialog's, outside .prose.
        ".prose ol li::marker --muted 4.13",
        // The bullet, not text: --faint is the quietest token the sheet has and
        // this is the one place it is asked to draw.
        ".prose ul li::marker --faint 2.70",
      ].sort(),
    );
  });

  it("tells today's readers when the evening half lands, in their own time zone", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('id="refresh-note"');
    expect(day).toContain('the evening update lands <strong>around " + PM + "</strong> (Oslo time)');
    expect(day).toContain("minsOf(PM) - minsOf(clock)");
    expect(day).toContain("in case you have them on");
    expect(day).toContain("your time");
    expect(day).toContain("left * 60000");
    // The subscribed reader's retirement is wired to the gated helper, and
    // nothing in this script collapses the note on its own.
    const note = [...day.matchAll(/<script>([^]*?)<\/script>/g)]
      .map((m) => m[1]!)
      .find((src) => src.includes("refresh-note"));
    expect(note, "the refresh-note script is not in the built day page").toBeDefined();
    expect(note).toContain("retireForSubscriber(slot, window, matchMedia(");
    // One collapse in the whole script, the gated one inside retireWhenPast:
    // the branch this replaced carried a second.
    expect(note!.match(/slot\.hidden = true/g)).toHaveLength(1);
    expect(note!.slice(note!.indexOf("slot.hidden = true"))).toContain("requestAnimationFrame");
  });

  // The note's own guard compares the url's day with today in Oslo and returns
  // when they differ, so an older page shipped it only to run it and stop:
  // 3,066 raw bytes and 1,093 gzipped apiece, dead on 31 of the 32 pages a
  // month builds. Only the newest day can be today, because no digest is dated
  // ahead of the day it is written on, which is the assumption this pins: a
  // future-dated file would take the newest slot and the note with it.
  it("ships the refresh note on the newest day alone", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const newest = readFileSync(join(out, "2026-07-05.html"), "utf8");
    expect(newest).toContain('id="refresh-note"');
    expect(newest).toContain("the evening update lands");
    for (const day of ["2026-07-03", "2026-07-04"]) {
      const older = readFileSync(join(out, `${day}.html`), "utf8");
      // The shared sheet still names .refresh-note on every page, so the
      // assertion is on the element and the script, not the string.
      expect(older, `${day} carries the refresh note markup`).not.toContain(
        'id="refresh-note"',
      );
      expect(older, `${day} carries the refresh note script`).not.toContain(
        "the evening update lands",
      );
      // The rest of the day page is untouched: the note is the only thing the
      // newest page has that its neighbours do not.
      expect(older).toContain('<span id="views" hidden>');
      expect(older).toContain('class="prose"');
    }
  });

  // #528 moved the markup and the script and left the sheet behind, so the five
  // rules named `.refresh-note` on all 34 documents and dressed the element on
  // one: 443 stripped bytes, 444 raw and 144 gzipped a page, 14,652 raw across
  // the 33 that can never match. Same move as #494's bell and #503's hero, and
  // the claim is theirs too: which document gets them. The ordering half is the
  // shell's and css.test.ts reads it there.
  it("ships the refresh note's rules on the newest day alone", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const newest = readFileSync(join(out, "2026-07-05.html"), "utf8");
    for (const rule of [
      ".refresh-note{margin:1.4rem 0 0",
      ".refresh-note::after{",
      ".refresh-note.draining::after{animation:drain",
      "@keyframes drain{",
      "(prefers-reduced-motion:reduce){.refresh-note.draining::after{animation:none}",
    ]) {
      expect(newest, `the newest day lost ${rule}`).toContain(rule);
    }
    // The chrome keeps the class the note shares with the index's #today and
    // 404.html, and only the half that dresses the note travels.
    for (const file of ["2026-07-03.html", "2026-07-04.html", "index.html", "404.html"]) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file} still ships .refresh-note`).not.toContain(".refresh-note");
      expect(html, `${file} still ships the drain animation`).not.toContain("drain");
      expect(html, `${file} lost .today-note`).toContain(".today-note{margin:0 0 1.5rem");
    }
  });

  it("walks a day page to its neighbours in both directions", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('<nav class="pager"');
    expect(day).toContain('rel="prev" href="2026-07-03.html"');
    expect(day).toContain('rel="next" href="2026-07-05.html"');
    expect(day).toContain("Fri, Jul 3");
    expect(day).toContain("Sun, Jul 5");
    // After the day's own reading, before the site chrome.
    expect(day.indexOf("</article>")).toBeLessThan(day.indexOf('class="pager"'));
    expect(day.indexOf('class="pager"')).toBeLessThan(day.indexOf('<footer class="foot">'));
  });

  // wcag 2.5.3 wants a control's visible words inside its accessible name, in
  // their visible order, which rules out both shapes the first version had:
  // "digest" between the two words, and no space before the date (the link's
  // two lines are flex items, so the name ran them together as "earlierFri").
  it("names each pager link with its own visible text, in order", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('aria-label="earlier Fri, Jul 3 digest"><span class="mono">&larr; earlier</span> Fri, Jul 3</a>');
    expect(day).toContain('aria-label="later Sun, Jul 5 digest"><span class="mono">later &rarr;</span> Sun, Jul 5</a>');
  });

  it("leaves off the neighbour a rolling month does not have", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    buildSite(root, out);
    const newest = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(newest).toContain('rel="prev" href="2026-07-03.html"');
    expect(newest).not.toContain('rel="next"');
    const oldest = readFileSync(join(out, "2026-07-03.html"), "utf8");
    expect(oldest).toContain('rel="next" href="2026-07-04.html"');
    expect(oldest).not.toContain('rel="prev"');
  });

  // Passes with or without the pager, so not a regression case: it pins that
  // the only day in the archive gets no empty nav rendered around nothing.
  it("renders no pager when the archive holds one day", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).not.toContain('class="pager"');
  });

  it("uses semantic landmarks with the buttons in the index masthead", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('<header class="head">');
    expect(index).toContain("<main>");
    expect(index.indexOf('id="notify"')).toBeLessThan(index.indexOf("<main>"));
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain('<nav class="crumbs" aria-label="archive">');
    expect(day).toContain("<article>");
    expect(day.indexOf("<header>")).toBeLessThan(day.indexOf('class="prose"'));
    const nf = readFileSync(join(out, "404.html"), "utf8");
    expect(nf).toContain('<nav class="crumbs" aria-label="archive">');
    expect(nf).toContain("<main>");
  });

  // A day page carries two navigation landmarks, the crumbs and the pager, and
  // an unnamed one is announced as a bare "navigation" in the landmark list.
  // Asserted over every built page rather than the crumbs alone, since the next
  // nav added anywhere is the one that would ship unnamed.
  it("names every navigation landmark it renders", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    for (const file of readdirSync(out).filter((f) => f.endsWith(".html"))) {
      const html = readFileSync(join(out, file), "utf8");
      const labels = [...html.matchAll(/<nav\b[^>]*>/g)].map((m) => /aria-label="([^"]*)"/.exec(m[0])?.[1] ?? "");
      for (const label of labels) expect(label, `${file} renders an unnamed nav`).not.toBe("");
      expect(new Set(labels).size, `${file} repeats a nav label`).toBe(labels.length);
    }
  });

  // The sheet's comments stopped riding to the reader with #470; the scripts'
  // kept riding until #477. Asserted over every built page rather than over
  // the shell alone, because the index and 404.html carry blocks the shell
  // never sees (notify.ts, today.ts, not-found.ts) and a new one would be
  // wired in the same way.
  it("ships no comment lines in any inline script", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    buildSite(root, out);
    let blocks = 0;
    for (const file of readdirSync(out).filter((f) => f.endsWith(".html"))) {
      const html = readFileSync(join(out, file), "utf8");
      for (const [, js] of html.matchAll(/<script>([^]*?)<\/script>/g)) {
        blocks += 1;
        const line = /^[ \t]*\/\/.*/m.exec(js!)?.[0];
        expect(line, `${file} ships a script comment: ${line}`).toBeUndefined();
      }
      // The three `//` that are not comments, and the tag that is not a
      // bare script, come through untouched.
      expect(html, `${file} lost a // that was not a comment`).toContain('!from.startsWith("//")');
      expect(html).toContain('src="//gc.zgo.at/count.js"');
    }
    expect(blocks).toBeGreaterThan(4);
  });

  // showModal() makes everything outside the dialog inert, so the dialog's own
  // accessible name is all a screen reader is given on entry, and a native
  // <dialog> takes no name from its contents. Chromium's AX tree printed
  // `dialog name=""` for the install help; axe is 0 violations on the open
  // dialog because aria-dialog-name selects [role="dialog"] only, and
  // html-validate has no rule for it, so the gate lives here. Asserted over
  // every built page, since the next dialog added anywhere is the one that
  // would ship unnamed.
  it("names every dialog it renders", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    buildSite(root, out);
    let dialogs = 0;
    for (const file of readdirSync(out).filter((f) => f.endsWith(".html"))) {
      const $ = load(readFileSync(join(out, file), "utf8"));
      for (const el of $("dialog").toArray()) {
        dialogs += 1;
        const label = ($(el).attr("aria-label") ?? "").trim();
        // A labelledby pointing at nothing, or at an element that renders
        // empty, is the same unnamed dialog with an attribute on it.
        const named =
          label !== "" ||
          ($(el).attr("aria-labelledby") ?? "")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .some((id) => $(`#${id}`).text().trim() !== "");
        expect(named, `${file} renders a dialog with no accessible name`).toBe(true);
      }
    }
    expect(dialogs).toBeGreaterThan(0);
  });

  // The canonical tag, the sitemap, the manifest's start_url and sw.js's
  // notification fallback all name the index "/", so a page linking the file
  // name serves it under a second url nothing advertises and goatcounter
  // counts separately. One url for one page, asserted on every built page
  // rather than on the crumbs alone, since any new link home would drift the
  // same way.
  it("links the index at its canonical / from every built page", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    buildSite(root, out);
    const pages = readdirSync(out).filter((f) => f.endsWith(".html"));
    expect(pages).toHaveLength(4);
    for (const file of pages) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file} links the index by file name`).not.toContain('href="index.html"');
    }
    for (const file of ["2026-07-03.html", "2026-07-04.html", "404.html"]) {
      expect(readFileSync(join(out, file), "utf8")).toContain('<nav class="crumbs" aria-label="archive"><a href="/">');
    }
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain(
      '<link rel="canonical" href="https://sift.yasint.dev/">',
    );
  });

  // Two claims in one fixture: yaml's \" arrives as a quote rather than as a
  // backslash, and the attribute it lands in is safe. The quote itself is set
  // typographically now, which is what makes it attribute-safe here; the
  // escaping that keeps the rest safe is asserted on the characters that
  // still need it.
  it("unescapes yaml quote escapes and keeps the attribute safe", () => {
    writeFileSync(
      join(root, "digests", "2026-07-04.md"),
      `---\ntitle: "sift: 2026-07-04"\ndescription: "it thinks \\"blackmail\\" quietly, 5 < 6 & up"\ndate: "2026-07-04"\n---\n\nbody\n`,
    );
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain("it thinks \u201cblackmail\u201d quietly");
    expect(index).not.toContain("\\\u201c");
    expect(index).not.toContain('blackmail\\');
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).toContain(
      '<meta name="description" content="it thinks \u201cblackmail\u201d quietly, 5 &lt; 6 &amp; up">',
    );
  });

  it("features the newest day as a hero above the older days", () => {
    digest("2026-07-03", "body");
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('class="hero"');
    expect(index).toContain('data-day="2026-07-05"');
    expect(index.match(/href="2026-07-05\.html"/g)).toHaveLength(1);
    expect(index.indexOf('class="hero"')).toBeLessThan(index.indexOf('class="days"'));
    expect(index.indexOf('class="hero"')).toBeGreaterThan(index.indexOf("<main>"));
    expect(index).toContain("top story of 2026-07-05");
  });

  // `.mono` takes 15% off the line it sits on to answer Space Mono's larger
  // x-height beside Karla. Over the 33 built pages 93 of the 94 `.mono` spans
  // do sit in a Karla parent; the index hero's date is the one that does not,
  // and there the shrink compounded a line already set in the same face:
  // 10.88px of date against 12.8px of weekday, the smallest text the site
  // sets. Either that line stops declaring the face, or it hands the span its
  // own size back; re-measured in chromium at 360/390/430/860, the line box
  // already held the taller text and nothing else on the page moved.
  it("sets the hero's date at the size of the line it sits on", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const sheet = readFileSync(join(out, "index.html"), "utf8");
    expect(sheet).toContain('.mono{font-family:"Space Mono",ui-monospace,monospace;font-size:.85em}');
    expect(sheet).toContain('.hero .when{margin:0 0 .5rem;font-family:"Space Mono",ui-monospace,monospace');
    expect(sheet).toContain(".hero .when .mono{font-size:1em}");
  });

  // The hero and the day list exist on the index alone, so their rules ship
  // with it: 730 stripped bytes and 145 gzipped that no selector on a day page
  // or 404.html can reach. Same move as #494's bell block, one block on. The
  // ordering half is the shell's and css.test.ts reads it there; here the
  // claim is which document gets them.
  it("ships the hero and day-list rules on the index alone", () => {
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    for (const rule of [
      ".hero{display:block",
      ".hero:hover .desc{",
      ".hero .read{",
      ".days{list-style:none",
      ".days li{",
      ".days a{display:block",
    ]) {
      expect(index, `the index lost ${rule}`).toContain(rule);
    }
    for (const file of ["2026-07-04.html", "2026-07-05.html", "404.html"]) {
      const html = readFileSync(join(out, file), "utf8");
      expect(html, `${file} carries hero markup`).not.toContain('class="hero"');
      for (const sel of [".hero{", ".hero ", ".hero:", ".days{", ".days ", ".days:"]) {
        expect(html, `${file} still ships ${sel}`).not.toContain(sel);
      }
    }
  });

  it("relabels the current and previous day client-side", () => {
    digest("2026-07-04", "body");
    digest("2026-07-05", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain('class="when"');
    expect(index).toContain('"yesterday"');
    expect(index).toContain("864e5");
    expect(index).toContain("relabel(el, label)");
  });

  // The word is Oslo's and the reader is not, so the date is what makes it
  // checkable: it stays on the row, and only the weekday half is rewritten.
  it("keeps the date on the row it relabels", () => {
    const relabel = new Function(`${RELABEL}\nreturn relabel;`)() as (
      el: unknown,
      label: string,
    ) => void;
    // The cell as build.ts emits it: a mono date, then one text node holding
    // the separator and the weekday.
    const weekday = { textContent: " · Sun, Dec 13" };
    const mono = { textContent: "2026-12-13", nextSibling: weekday };
    const cell: Record<string, unknown> = { textContent: "2026-12-13 · Sun, Dec 13" };
    cell.querySelector = (sel: string) => (sel === ".mono" ? mono : null);
    relabel({ querySelector: () => cell }, "today");
    expect(weekday.textContent).toBe(" · today");
    expect(mono.textContent).toBe("2026-12-13");
    expect(cell.textContent).toBe("2026-12-13 · Sun, Dec 13");
  });

  // Belt: the relabel runs above the ?today=1 redirect in the same script, so
  // a cell without its mono span degrades to the old line instead of throwing.
  it("falls back to the bare word when the row carries no mono date", () => {
    const relabel = new Function(`${RELABEL}\nreturn relabel;`)() as (
      el: unknown,
      label: string,
    ) => void;
    const cell = { textContent: "2026-07-04", querySelector: () => null };
    relabel({ querySelector: () => cell }, "yesterday");
    expect(cell.textContent).toBe("yesterday");
  });

  it("ends the day list without a rule and notes retention on the index", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain(".days li:last-child{border-bottom:none}");
    expect(index).toContain("rolling month");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).not.toContain("rolling month");
  });

  it("gives the notify and install buttons icons and an install prompt hook", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain("M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9");
    expect(index).toContain("beforeinstallprompt");
    expect(index).toContain("install app");
    expect(index).toContain("display-mode: standalone");
    expect(index).toContain("getInstalledRelatedApps");
    expect(index).toContain("<span>installed</span>");
    expect(index).toContain("20 6 9 17 4 12");
    expect(index).toContain("sift-installed");
    expect(index).toContain("FLAG_TTL");
    expect(index).toContain('<dialog id="install-help"');
    expect(index).toContain("Add to Home Screen");
    const day = readFileSync(join(out, "2026-07-04.html"), "utf8");
    expect(day).not.toContain("beforeinstallprompt");
  });

  it("keeps the hidden attribute working on the notify block's buttons", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    const css = /<style>([^]*?)<\/style>/.exec(index)?.[1] ?? "";
    // An author display declaration outranks the ua sheet's
    // [hidden]{display:none} whatever the specificity, so a class here that
    // sets display needs a guard of its own or el.hidden = true is a no-op on
    // it. notify.ts builds the install button hidden and reveals it when the
    // browser offers beforeinstallprompt; unguarded it shipped visible and
    // dead instead, and at 120px beside the bell it took .notify to 241px,
    // past .head's wrap point under ~480px, so the archive dropped 54px when
    // the bell landed. .notify had the guard from the start; its buttons did
    // not, which is the same rule forgotten one element down.
    const sets = [...css.matchAll(/^\.(notify[a-z-]*)\{[^}]*display:(?!none)/gm)].map((m) => m[1]);
    expect(sets).toContain("notify-btn");
    for (const cls of new Set(sets)) {
      expect(css, `.${cls} sets display with no [hidden] guard`).toContain(`.${cls}[hidden]{display:none}`);
    }
    expect(index).toContain("install.hidden = true");
  });

  // The notify script never runs under vitest, so drive the shipped source in
  // a stand-in dom the way sw.test.ts drives the worker: what the assertion
  // reads is the bell at the moment it joins the row. serviceWorker.ready is
  // left pending, which is every reader's state at first paint, and the
  // install path un-hides that row from inside it (a standalone launch, or
  // the 7-day installed flag). Appended empty, the bell sat in an installed
  // reader's header as a 28x15 button with no text and no title, and took the
  // archive down 54px when it filled: cls 0.1859 against 0.0000074 with the
  // label there from the start. Hiding it until ready measures worse (0.2177),
  // because the row then wraps late rather than not at all.
  it("gives the bell its label before it joins the header row", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    const src = [...index.matchAll(/<script>([^]*?)<\/script>/g)]
      .map((m) => m[1]!)
      .find((s) => s.includes("PushManager"));
    expect(src, "the notify script is not in the built index").toBeDefined();

    type Node = { innerHTML: string; hidden: boolean; [k: string]: unknown };
    const node = (): Node => ({
      className: "",
      innerHTML: "",
      title: "",
      hidden: false,
      disabled: false,
      classList: { add: () => {}, remove: () => {} },
      querySelector: () => null,
      addEventListener: () => {},
      append: () => {},
      prepend: () => {},
    });
    const joined: Node[] = [];
    const slot: Node = { ...node(), hidden: true, prepend: (n: Node) => void joined.push(n) };

    new Function("document", "navigator", "window", "matchMedia", "localStorage", src!)(
      { getElementById: (id: string) => (id === "notify" ? slot : node()), createElement: () => node() },
      { serviceWorker: { ready: new Promise(() => {}) } },
      { PushManager: class {}, addEventListener: () => {} },
      () => ({ matches: false }),
      { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    );

    // No install event in this stand-in, so the bell is the only control that
    // reaches the row, and it carries the idle face rather than an empty box.
    expect(joined).toHaveLength(1);
    expect(joined[0]!.innerHTML).not.toBe("");
    expect(joined[0]!.innerHTML).toContain("notify me");
    expect(joined[0]!.title).toBe("get a push when a new digest lands");
    // render() still owns the reveal: nothing un-hides the row before it.
    expect(slot.hidden).toBe(true);
  });

  // Same stand-in, driven one step further: the click handler, with the round
  // trip parked on a gate so the busy window is open while the assertions run.
  // Chromium takes focus off an element that becomes disabled, so the reader
  // who pressed enter on the bell was dropped onto <body> for the whole trip
  // (activeElement BUTTON -> BODY at +150ms, in both permission outcomes, the
  // a11y tree's focused flag with it) and the label change the press exists
  // for, notify me -> on, landed on an element nothing was reading. The gate
  // is the property: the handler holds its window in aria instead, so the
  // button stays focusable, and the closure flag does the guarding the
  // property used to do for free.
  it("keeps the bell focusable while it works, and says so in aria", async () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    const src = [...index.matchAll(/<script>([^]*?)<\/script>/g)]
      .map((m) => m[1]!)
      .find((s) => s.includes("PushManager"));
    expect(src, "the notify script is not in the built index").toBeDefined();

    type Fake = {
      disabled: boolean;
      hidden: boolean;
      attr: Record<string, string>;
      cls: Set<string>;
      clicks: Array<() => Promise<void>>;
      getAttribute: (n: string) => string | null;
      [k: string]: unknown;
    };
    const node = (): Fake => {
      const attr: Record<string, string> = {};
      const cls = new Set<string>();
      const clicks: Array<() => Promise<void>> = [];
      return {
        className: "",
        innerHTML: "",
        title: "",
        hidden: false,
        disabled: false,
        attr,
        cls,
        clicks,
        setAttribute: (n: string, v: string) => void (attr[n] = v),
        removeAttribute: (n: string) => void delete attr[n],
        getAttribute: (n: string) => attr[n] ?? null,
        classList: { add: (c: string) => void cls.add(c), remove: (c: string) => void cls.delete(c) },
        querySelector: () => null,
        addEventListener: (t: string, fn: () => Promise<void>) => void (t === "click" && clicks.push(fn)),
        append: () => {},
        prepend: () => {},
      };
    };
    const joined: Fake[] = [];
    const slot: Fake = { ...node(), hidden: true, prepend: (n: Fake) => void joined.push(n) };

    // The reader is already subscribed, so the press is the unsubscribe trip:
    // one DELETE and one unsubscribe(), both behind a gate this test holds.
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let deletes = 0;
    const dropped: string[] = [];
    const sub = {
      endpoint: "https://push.test/ep",
      unsubscribe: async () => void dropped.push("gone"),
    };
    const ready = Promise.resolve({ pushManager: { getSubscription: async () => sub } });

    new Function("document", "navigator", "window", "matchMedia", "localStorage", "fetch", src!)(
      { getElementById: (id: string) => (id === "notify" ? slot : node()), createElement: () => node() },
      { serviceWorker: { ready } },
      { PushManager: class {}, addEventListener: () => {} },
      () => ({ matches: false }),
      { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      async () => {
        await gate;
        deletes += 1;
        return { ok: true };
      },
    );

    const bell = joined[0]!;
    expect(bell.clicks).toHaveLength(1);
    const press = bell.clicks[0]!;
    const inFlight = press();
    await new Promise((r) => setTimeout(r, 0));

    // mid-window: the button is still the focusable thing the reader pressed
    expect(bell.disabled, "a disabled button loses focus in chromium").toBe(false);
    expect(bell.getAttribute("aria-disabled")).toBe("true");
    expect(bell.getAttribute("aria-busy")).toBe("true");
    expect(bell.cls.has("busy")).toBe(true);
    expect(deletes, "the round trip is parked on the gate").toBe(0);

    // and a second press inside the window is still a no-op, which is the one
    // thing the disabled property was doing for us
    await press();
    await new Promise((r) => setTimeout(r, 0));
    expect(deletes).toBe(0);
    expect(dropped).toHaveLength(0);

    open();
    await inFlight;
    expect(deletes, "one press, one round trip").toBe(1);
    expect(dropped).toHaveLength(1);
    expect(bell.disabled).toBe(false);
    expect(bell.getAttribute("aria-disabled")).toBe(null);
    expect(bell.getAttribute("aria-busy")).toBe(null);
    expect(bell.cls.has("busy")).toBe(false);
  });

  it("keeps hover off the notify buttons that are disabled", () => {
    digest("2026-07-04", "body");
    buildSite(root, out);
    const index = readFileSync(join(out, "index.html"), "utf8");
    const css = /<style>([^]*?)<\/style>/.exec(index)?.[1] ?? "";
    // :hover matches a disabled button; :active does not. So every hover rule
    // on .notify-btn has to say so in its own selector, because the sheet's
    // earlier answer -- a .notify-btn:disabled:hover rule undoing hover one
    // declaration at a time -- undid border-color and left color standing,
    // and chromium duly painted the installed chip and every in-flight click
    // --bold under the pointer, the enabled hover's own colour. The same rule
    // forgotten one state down, which is this block's recurring failure.
    // aria-disabled is that one state down: the bell's busy window lives there
    // now so it keeps focus, and a focusable button matches :active as well as
    // :hover, so both pressed states need the guard the property gave for free.
    const hovers = [...css.matchAll(/^(\.notify-btn[^{]*:hover[^{]*)\{/gm)].map((m) => m[1]!);
    expect(hovers.length).toBeGreaterThan(0);
    for (const sel of hovers) {
      expect(sel, `${sel} can match a disabled button`).toContain(":not(:disabled)");
      expect(sel, `${sel} can match the bell while it works`).toContain(':not([aria-disabled="true"])');
    }
    const actives = [...css.matchAll(/^(\.notify-btn[^{]*:active[^{]*)\{/gm)].map((m) => m[1]!);
    expect(actives.length).toBeGreaterThan(0);
    for (const sel of actives) {
      // :active cannot reach a disabled button at all, so that guard is the
      // aria one only.
      expect(sel, `${sel} can match the bell while it works`).toContain(':not([aria-disabled="true"])');
    }
    // and the enabled hover is still there to be guarded
    expect(css).toContain(
      '.notify-btn:not(:disabled):not([aria-disabled="true"]):hover{border-color:var(--accent);color:var(--bold)}',
    );
  });

  // The claim is readability on paper, so assert the ratio rather than the
  // hexes: chrome prints with background graphics off, which leaves the sheet
  // white and every token as declared (--text 1.29:1 against it, --body 2.15).
  // Computed from the print block's own :root, so a later retune that drops a
  // token back below AA fails here even if it keeps the block's shape.
  it("re-inks the palette for print so a printed digest reads on paper", () => {
    digest("2026-07-04", "## Section\n\n- **lead**: [story](https://example.com/a) why it matters");
    buildSite(root, out);
    for (const file of ["index.html", "2026-07-04.html"]) {
      const html = readFileSync(join(out, file), "utf8");
      const block = /@media print\{([^]*?)\n\}/.exec(html);
      expect(block, `${file} has no @media print block`).not.toBeNull();
      const css = block?.[1] ?? "";

      const channel = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const onPaper = (hex: string): number => {
        const n = Number.parseInt(hex.slice(1), 16);
        const l =
          0.2126 * channel(((n >> 16) & 255) / 255) +
          0.7152 * channel(((n >> 8) & 255) / 255) +
          0.0722 * channel((n & 255) / 255);
        return 1.05 / (l + 0.05);
      };
      for (const token of ["text", "bold", "body", "muted", "faint", "accent"]) {
        const hex = new RegExp(`--${token}:(#[0-9a-f]{6})`).exec(css)?.[1];
        expect(hex, `${file}: print block leaves --${token} at its screen value`).toBeDefined();
        expect(onPaper(hex!), `${file}: --${token} is ${hex} on paper`).toBeGreaterThanOrEqual(4.5);
      }

      // The sheet stays white even for a reader who prints backgrounds, and
      // that takes both halves: background:none drops the page's own paint,
      // color-scheme decides which ua canvas is under it. Left dark, the
      // re-inked palette prints on #121212 at 1.06:1 and every ratio above
      // is measured against a sheet the reader never gets.
      expect(css).toContain("color-scheme:light");
      expect(css).toContain("body{max-width:none;padding:0;background:none}");
      expect(css).toContain(".crumbs,.pager,.notify,.today-note{display:none}");
    }
  });

  // The webfont request is narrowed to the faces the pages actually render,
  // which makes it a claim about the sheet rather than a preference: google
  // instances a variable font to the range it is asked for, so a weight the
  // sheet starts setting after this is a weight the browser has to fake. Both
  // tests read the request and the sheet out of the same built page, so they
  // fail together on whichever half moves.
  it("asks google for every weight the sheet sets, and no face it never does", () => {
    digest("2026-02-01", "lead\n\n## Section\n\n- [one](https://e.test/1)");
    buildSite(root, out);
    const html = readFileSync(join(out, "2026-02-01.html"), "utf8");
    const request = /<link rel="preload" as="style" href="([^"]+)"/.exec(html)?.[1];
    expect(request, "the built page carries no webfont preload").toBeDefined();
    const sheet = html.split("<style>")[1]!.split("</style>")[0]!.replace(/\/\*[\s\S]*?\*\//g, "");

    // family -> does the request cover this weight. Each spec is a single
    // weight or a `lo..hi` variable range, and the axis list says whether an
    // italic face was asked for at all.
    const asked = new Map<string, (w: number) => boolean>();
    // Split on the query separators, not on "&" alone: the first segment of a
    // "&"-split is the whole url up to the first family, which parses as no
    // family at all and quietly files its weights under the body's.
    for (const family of request!.split(/[?&]/).filter((part) => part.startsWith("family="))) {
      const [name, axes = ""] = family.slice("family=".length).split(":");
      const spec = axes.split("@")[1]?.split(",").at(-1) ?? "400";
      const [lo, hi = lo] = spec.split("..").map(Number);
      asked.set(name!.replace(/\+/g, " "), (w) => w >= lo! && w <= hi!);
      expect(axes.startsWith("ital"), `the request asks ${name} for an italic face`).toBe(false);
    }
    // Nothing in the sheet sets one, and no page or digest in the archive has
    // ever carried an em, i, cite, dfn or var, which is why the axis is gone.
    expect(/font-style:\s*italic/.test(sheet), "the sheet sets an italic the request no longer asks for").toBe(false);

    // A rule's family is the one it names, or the body's when it names none:
    // the sheet overrides the family only on rules that pin a weight too.
    const bodyFamily = /body\{[^}]*font:[^;}]*?"([^"]+)"/.exec(sheet)![1]!;
    expect(asked.has(bodyFamily), `the request never names the body family ${bodyFamily}`).toBe(true);
    const used = new Set<string>();
    for (const rule of sheet.replace(/@font-face\{[^}]*\}/g, "").split("}")) {
      const brace = rule.indexOf("{");
      if (brace < 0) continue;
      const declarations = rule.slice(brace + 1);
      const weight =
        /(?:^|;)\s*font-weight:\s*(\d{3})/.exec(declarations)?.[1] ?? /(?:^|;)\s*font:\s*(\d{3})/.exec(declarations)?.[1];
      if (!weight) continue;
      const named = /font(?:-family)?:[^;}]*?"([^"]+)"/.exec(declarations)?.[1];
      used.add(`${named && asked.has(named) ? named : bodyFamily}|${weight}`);
    }
    // The ua answers <strong> with 700 on whatever family it inherits, and the
    // prose is full of it, so the body family carries that weight too.
    used.add(`${bodyFamily}|700`);
    expect(used.size).toBeGreaterThan(3);
    for (const pair of [...used].sort()) {
      const [family, weight] = pair.split("|");
      expect(
        asked.get(family!)!(Number(weight)),
        `the sheet sets ${family} ${weight}, outside the range the request asks for`,
      ).toBe(true);
    }
  });

  it("ships the same webfont request to readers with and without js", () => {
    digest("2026-02-01", "lead\n\n- [one](https://e.test/1)");
    buildSite(root, out);
    for (const file of readdirSync(out).filter((f) => f.endsWith(".html"))) {
      const html = readFileSync(join(out, file), "utf8");
      const preload = /<link rel="preload" as="style" href="([^"]+)"/.exec(html)?.[1];
      const fallback = /<noscript><link rel="stylesheet" href="([^"]+)"><\/noscript>/.exec(html)?.[1];
      expect(fallback, `${file}: the noscript copy asks for a different stylesheet`).toBe(preload);
    }
  });
});
