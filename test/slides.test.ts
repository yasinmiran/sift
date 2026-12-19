import { describe, expect, it } from "vitest";
import { altText, buildCards, renderSheetHtml, renderSlideHtml, slideMeta, type CoverCard, type StoryCard } from "../src/slides/cards";
import type { SlidePost } from "../src/slides/data";

const POST: SlidePost = {
  slot: "am",
  hook: "OpenAI ships GPT-6 and the margin war begins",
  caption: "gpt-6 lands. full digest at sift.yasint.dev (link in bio)",
  hashtags: ["#tech", "#ai", "#devtools"],
  slides: [
    {
      number: 1,
      category: "ai / llms",
      title: "GPT-6 lands at $2/M tokens",
      desc: "a 5x cut with ==real margin pain== for rivals",
      url: "https://example.com/gpt6",
    },
    {
      number: 2,
      category: "security & privacy",
      title: "Chat Control returns",
      desc: "((mandatory scanning)) is back on the table",
      url: "https://www.heise.de/en/news/x",
      terms: [{ abbr: "Chat Control", gloss: "the EU proposal to scan private messages" }],
    },
  ],
};

const DAY = "2026-07-11";

describe("buildCards", () => {
  const cards = buildCards(DAY, POST);

  it("wraps the post's slides in a cover and a cta", () => {
    expect(cards.map((c) => c.kind)).toEqual(["cover", "story", "story", "cta"]);
    expect(cards[0]).toEqual({ kind: "cover", day: DAY, slot: "am", hook: POST.hook });
    const story = cards[1] as StoryCard;
    expect(story.category).toBe("ai / llms");
    expect(story.title).toBe("GPT-6 lands at $2/M tokens");
    expect(story.desc).toBe("a 5x cut with ==real margin pain== for rivals");
  });

  it("defensively truncates a runaway title at a word boundary", () => {
    const long = buildCards(DAY, {
      ...POST,
      slides: [{ ...POST.slides[0]!, title: "very long headline words ".repeat(8).trim() }],
    })[1] as StoryCard;
    expect(long.title.length).toBeLessThanOrEqual(120);
    expect(long.title.endsWith("…")).toBe(true);
    const unbroken = buildCards(DAY, {
      ...POST,
      slides: [{ ...POST.slides[0]!, title: "x".repeat(200) }],
    })[1] as StoryCard;
    expect(unbroken.title.length).toBeLessThanOrEqual(120);
    expect(unbroken.title.endsWith("…")).toBe(true);
  });

  it("keeps a marked title whole when its visible length fits the cap", () => {
    const marked = `==${"t".repeat(20)}== ${"u".repeat(97)}`;
    const card = buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title: marked }] })[1] as StoryCard;
    expect(card.title).toBe(marked);
  });

  it("strips stray marks from the hook and caps runaway categories", () => {
    const cards = buildCards(DAY, {
      ...POST,
      hook: "a ==marked== hook",
      slides: [{ ...POST.slides[0]!, category: "a very long category label that wraps" }],
    });
    expect((cards[0] as CoverCard).hook).toBe("a marked hook");
    expect((cards[1] as StoryCard).category.length).toBeLessThanOrEqual(28);
  });

  it("never leaves an unpaired pen marker after truncation", () => {
    const cut = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          desc: `short lead then ==a marked phrase that is definitely long enough to straddle the one hundred and ten character cap==`,
        },
      ],
    })[1] as StoryCard;
    expect(cut.desc).not.toContain("==");
  });
});

describe("altText", () => {
  const cards = buildCards(DAY, POST);

  it("describes each card kind in plain text, pen marks stripped, no source", () => {
    expect(altText(cards[0]!)).toBe("sift, Sat, Jul 11: OpenAI ships GPT-6 and the margin war begins");
    expect(altText(cards[1]!)).toBe("GPT-6 lands at $2/M tokens: a 5x cut with real margin pain for rivals");
    expect(altText(cards[3]!)).toBe("sift.yasint.dev: the day's tech, sifted twice daily");
  });

  // A story alt hands over whole sentences or none, so every property below
  // about where a cut lands now lives on the cover, which composes
  // "sift, {day}: {hook}" and has nothing droppable to give back. The prefix's
  // own commas sit at 4 and 9, under truncate's 0.8 floor, so they are rejected
  // in all four and only the hook can reach the boundary on test.
  it("spends the budget rather than stopping at an early clause boundary", () => {
    const card = buildCards(DAY, {
      ...POST,
      hook: "The FAA grounded every departure in America for several hours on Friday night after a network update failed",
    })[0]!;
    expect(altText(card)).toBe(
      "sift, Sat, Jul 11: The FAA grounded every departure in America for several hours on Friday night\u2026",
    );
  });

  it("still ends on a clause when the comma is late enough to afford it", () => {
    const card = buildCards(DAY, {
      ...POST,
      hook: "Microsoft said email started coming back after almost two days of outage, with no cause named yet",
    })[0]!;
    expect(altText(card)).toBe(
      "sift, Sat, Jul 11: Microsoft said email started coming back after almost two days of outage\u2026",
    );
  });

  // The semicolon lands at 95 and the word boundary at 96, so the slice ends on
  // it and only trimTail can take it off: without the ";" in its class the alt
  // reads "invalid;\u2026".
  it("does not end a cut on the hook's own semicolon", () => {
    const card = buildCards(DAY, {
      ...POST,
      hook: "Most of the automated bug submissions sent to the project turned out invalid; nothing usable arrived",
    })[0]!;
    expect(altText(card)).toBe(
      "sift, Sat, Jul 11: Most of the automated bug submissions sent to the project turned out invalid\u2026",
    );
  });

  // The same arithmetic one character along, for the other half of trimTail's
  // class: a colon at 95, the word boundary at 96, "founder:\u2026" without it.
  it("does not end a cut on a colon inside the hook", () => {
    const card = buildCards(DAY, {
      ...POST,
      hook: "Nvidia named an interim chief after thirty-three years of one single founder: the board moved fast",
    })[0]!;
    expect(altText(card)).toBe(
      "sift, Sat, Jul 11: Nvidia named an interim chief after thirty-three years of one single founder\u2026",
    );
  });

  // 2026-11-14/am/card-3, published as written here. The title is 84 of the 100
  // characters and the desc is 72, so the old composition spent the remaining 14
  // on "A leaked plan\u2026" and threw the point away. 337 of the archive's 338
  // story alts read like that; the title alone is a whole sentence.
  it("drops the desc whole rather than handing over a fragment of it", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Amazon plans to catalog nearly every product sold online, even ones it does not sell",
          desc: "A leaked plan aims to make its index the one AI shopping agents rely on.",
        },
      ],
    })[1]!;
    expect(altText(card)).toBe(
      "Amazon plans to catalog nearly every product sold online, even ones it does not sell",
    );
  });

  // 2026-11-13/am/card-7, published as written here: 32 characters of room and a
  // first sentence of 17, so the budget buys a clause that closes.
  it("keeps as many of the desc's sentences as fit", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "The FAA takes its AI rerouting advice nationwide after 180 flights",
          desc: "Airlines back it. The controllers' union says it was not involved in design or testing.",
        },
      ],
    })[1]!;
    expect(altText(card)).toBe(
      "The FAA takes its AI rerouting advice nationwide after 180 flights: Airlines back it.",
    );
  });

  // "As many as fit" is two sentences fitting, not one: with 39 characters of
  // room and stops at 9 and 34, taking the first fitting stop rather than the
  // last would publish "A record." and keep the point to itself.
  it("keeps every sentence that fits, not only the first", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Microsoft patched more than 1,400 flaws in one single batch",
          desc: "A record. The largest of the year.",
        },
      ],
    })[1]!;
    expect(altText(card)).toBe(
      "Microsoft patched more than 1,400 flaws in one single batch: A record. The largest of the year.",
    );
  });

  // The two edges of the room, one character apart on the same title, because
  // one case can only hold one of them down: 39 characters of room against a
  // desc of 39 and a desc of 40. Either edge off by one either overruns
  // instagram's budget or throws away a sentence that was paid for.
  it("keeps a desc that ends exactly on the budget", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Microsoft patched more than 1,400 flaws in one single batch",
          desc: "A record batch, the largest in the run.",
        },
      ],
    })[1]!;
    const alt = altText(card);
    expect(alt).toBe(
      "Microsoft patched more than 1,400 flaws in one single batch: A record batch, the largest in the run.",
    );
    expect(alt.length).toBe(100);
  });

  it("drops a desc that overruns the budget by one character", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Microsoft patched more than 1,400 flaws in one single batch",
          desc: "A record batch, the largest of the year.",
        },
      ],
    })[1]!;
    expect(altText(card)).toBe("Microsoft patched more than 1,400 flaws in one single batch");
  });

  // A period is a sentence end only when whitespace follows it, which is the
  // whole of the guard: the desc's only real stop is its last character, 50 of
  // the 36 characters on offer, so the desc goes. Reading "$1.4T" as a boundary
  // instead would fit and publish "\u2026inference chips: A $1.".
  it("does not take a period inside a number as a sentence end", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Fractile raises seven billion dollars to build inference chips",
          desc: "A $1.4T valuation, about 12% up on the last round.",
        },
      ],
    })[1]!;
    expect(altText(card)).toBe("Fractile raises seven billion dollars to build inference chips");
  });

  // The case that used to leave a cut sitting on altText's own joining colon
  // (an 88-character title, the word boundary falling on the space right after
  // the colon, the desc never arriving). A title that fills the budget is now
  // handed over as itself: no joiner, no ellipsis, nothing promised.
  it("hands over a budget-filling title with no joiner and no ellipsis", () => {
    const card = buildCards(DAY, {
      ...POST,
      slides: [
        {
          ...POST.slides[0]!,
          title: "Nvidia's board approached the Arm chief about succeeding Jensen Huang, sources say today",
          desc: "The approach was informal",
        },
      ],
    })[1]!;
    const alt = altText(card);
    expect(alt).toBe("Nvidia's board approached the Arm chief about succeeding Jensen Huang, sources say today");
    expect(alt.endsWith("\u2026")).toBe(false);
    expect(alt).not.toContain(": ");
  });

  it("caps alt text at instagram's 100 characters", () => {
    const long = buildCards(DAY, {
      ...POST,
      slides: [{ ...POST.slides[0]!, title: "word ".repeat(25).trim(), desc: "a why clause that adds length" }],
    })[1]!;
    const alt = altText(long);
    expect(alt.length).toBeLessThanOrEqual(100);
    expect(alt.endsWith("…")).toBe(true);
  });
});

describe("slideMeta", () => {
  const cards = buildCards(DAY, POST);

  it("pairs each png with its alt text and carries the post singletons", () => {
    const meta = slideMeta(DAY, POST, cards);
    expect(meta.day).toBe(DAY);
    expect(meta.slot).toBe("am");
    expect(meta.caption).toContain("link in bio");
    expect(meta.hashtags).toEqual(["#tech", "#ai", "#devtools"]);
    expect(meta.cards.map((c) => c.file)).toEqual([1, 2, 3, 4].map((n) => `card-${n}.png`));
    expect(meta.cards[1]!.alt).toContain("GPT-6");
  });
});

describe("renderSlideHtml", () => {
  const cards = buildCards(DAY, POST);

  it("renders a 1080x1350 card with the brand fonts and a counter", () => {
    const html = renderSlideHtml(cards[1]!, 1, cards.length);
    expect(html).toContain("width:1080px");
    expect(html).toContain("height:1350px");
    expect(html).toContain("Fraunces");
    expect(html).toContain("Karla");
    expect(html).toContain("2/4");
    expect(html).toContain("text-wrap:balance");
  });

  it("draws underlines as hand-drawn strokes and flattens stray circle marks", () => {
    const marked = renderSlideHtml(cards[1]!, 1, cards.length);
    expect(marked).toContain('<span class="pen-u">real margin pain</span>');
    expect(marked).not.toContain("==real margin pain==");
    const circled = renderSlideHtml(cards[2]!, 2, cards.length);
    expect(circled).toContain("mandatory scanning is back on the table");
    expect(circled).not.toContain("pen-o");
    expect(circled).not.toContain("((");
    const titleMarked = renderSlideHtml(
      buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title: "the ==$50,000== bounty" }] })[1]!,
      1,
      4,
    );
    expect(titleMarked).toContain('<span class="pen-u">$50,000</span>');
  });

  // A card title is set at 58-78px in a 904px measure, so a marked phrase
  // wraps on 17 of the archive's 98 marked cards and one takes three lines.
  // box-decoration-break's initial `slice` draws the scribble once across the
  // whole inline box and gives each line a piece of it, which paints a flat
  // segment where the curve should be; `clone` draws the stroke under every
  // line. The png is posted with no human in between, so the stylesheet is
  // the gate.
  it("draws a full stroke under each line a wrapped underline takes", () => {
    const html = renderSlideHtml(cards[1]!, 1, cards.length);
    const rule = /\.pen-u\{([^}]*)\}/.exec(html)?.[1];
    expect(rule, "no .pen-u rule on the card").toBeDefined();
    expect(rule, ".pen-u slices its scribble across the lines").toContain("box-decoration-break:clone");
    // Safari still wants the prefix, so both spellings or neither.
    expect(rule, ".pen-u is unprefixed only; safari keeps slicing").toContain(
      "-webkit-box-decoration-break:clone",
    );
    expect(html, "something sets box-decoration-break back").not.toMatch(/box-decoration-break:(?!clone)/);
  });

  it("shows a lowercased date on the cover and flags the evening post in amber", () => {
    const cover = renderSlideHtml(cards[0]!, 0, cards.length);
    expect(cover).toContain("Sat, Jul 11");
    expect(cover).toContain("text-transform:lowercase");
    expect(cover).not.toContain("evening");
    const pm = renderSlideHtml(buildCards(DAY, { ...POST, slot: "pm" })[0]!, 0, 4);
    expect(pm).toContain('<span class="dot">&middot; evening</span>');
  });

  it("hands a line's own full stop to the accent dot rather than printing both", () => {
    const stopped: CoverCard = { kind: "cover", day: DAY, slot: "am", hook: "Trump just called that fear a hoax." };
    const html = renderSlideHtml(stopped, 0, 4);
    expect(html).toContain('a hoax<span class="dot">.</span></p>');
    expect(html).not.toContain("a hoax.<span");
    const title = renderSlideHtml(
      buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title: "GPT-6 lands at $2/M tokens." }] })[1]!,
      1,
      4,
    );
    expect(title).toContain('$2/M tokens<span class="dot">.</span></h1>');
    expect(title).not.toContain("tokens.<span");
  });

  it("reads the stop under a trailing pen mark, not the marker", () => {
    const marked = renderSlideHtml(
      buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title: "the ==$2/M price war.==" }] })[1]!,
      1,
      4,
    );
    expect(marked).toContain('<span class="pen-u">$2/M price war</span><span class="dot">.</span></h1>');
    expect(marked).not.toContain("price war.</span>");
    const asked = renderSlideHtml(
      buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title: "who pays for ==the compute?==" }] })[1]!,
      1,
      4,
    );
    expect(asked).toContain('<span class="pen-u">the compute?</span></h1>');
  });

  it("leaves a line that stops on its own mark alone, and still closes an open one", () => {
    const asking: CoverCard = { kind: "cover", day: DAY, slot: "am", hook: "who is paying for the compute?" };
    const question = renderSlideHtml(asking, 0, 4);
    expect(question).toContain("the compute?</p>");
    expect(question).not.toContain("compute?<span");
    const runaway = buildCards(DAY, {
      ...POST,
      slides: [{ ...POST.slides[0]!, title: "very long headline words ".repeat(8).trim() }],
    })[1]!;
    expect(renderSlideHtml(runaway, 1, 4)).toContain("…</h1>");
    expect(renderSlideHtml(cards[0]!, 0, cards.length)).toContain('margin war begins<span class="dot">.</span></p>');
    expect(renderSlideHtml(cards[1]!, 1, cards.length)).toContain('$2/M tokens<span class="dot">.</span></h1>');
  });

  it("sizes a title by its visible text, so a pen mark cannot shrink it a step", () => {
    const size = (title: string): string => {
      const html = renderSlideHtml(buildCards(DAY, { ...POST, slides: [{ ...POST.slides[0]!, title }] })[1]!, 1, 4);
      return /font-size:(\d+)px;line-height:1\.2;/.exec(html)![1]!;
    };
    // 62 characters of source, 58 of ink: 2026-09-24 pm published this one a
    // size down, and the same line without the markers never did.
    expect(size("OpenAI sat on an Australian government hack for ==five weeks==")).toBe("78");
    expect(size("OpenAI sat on an Australian government hack for five weeks")).toBe("78");
    // The other breakpoint, 101 against 97.
    expect(
      size("OpenAI sat on an Australian government hack for ==five weeks== and told nobody until the audit landed"),
    ).toBe("68");
    // A title that is genuinely long still steps down, marks or not (64 of ink).
    expect(size("OpenAI sat on an Australian government hack for ==five whole weeks==")).toBe("68");
  });

  // A column's free space goes to its auto margins in equal shares, so a
  // third one is not neutral. `.bottom{margin-top:auto}` was that third: the
  // cover and cta blocks declare `margin:auto 0` and landed a third of the
  // way down rather than halfway, driven in chromium across the archive's 62
  // posts at 90-115px above the declared centre on every cover (gaps 210/420,
  // not 315/315) and 136px on every cta. The 386 story cards never showed it,
  // because their block opens on a fixed 192px and the column already carried
  // the one auto margin. Counted here rather than measured, since `npm test`
  // runs without a browser: what has to stay true is that the chrome rows add
  // none, so the only auto margins in the column are the ones the body block
  // asks for.
  it("leaves the body block the column's only auto margins", () => {
    /** How many of a style's block-direction margins resolve to `auto`. */
    const autoEdges = (style: string): number => {
      let top = "";
      let bottom = "";
      for (const decl of style.split(";")) {
        const [prop, value] = decl.split(":").map((s) => s.trim());
        if (prop === "margin-top") top = value ?? "";
        else if (prop === "margin-bottom") bottom = value ?? "";
        else if (prop === "margin") {
          const parts = (value ?? "").split(/\s+/);
          top = parts[0] ?? "";
          bottom = parts.length >= 3 ? parts[2]! : (parts[0] ?? "");
        }
      }
      return (top === "auto" ? 1 : 0) + (bottom === "auto" ? 1 : 0);
    };
    for (const [i, card] of cards.entries()) {
      const html = renderSlideHtml(card, i, cards.length);
      const rows = [...html.matchAll(/\.(top|bottom)\{([^}]*)\}/g)];
      expect(rows.map((r) => r[1])).toEqual(["top", "bottom"]);
      for (const row of rows) {
        expect(autoEdges(row[2]!), `card ${i + 1}: .${row[1]} adds an auto margin to the column`).toBe(0);
      }
    }
    // And the body block still places itself: the cover and the cta centre on
    // two, the story card hangs from its fixed top margin on one.
    const bodyMargin = (html: string): string => /<div style="margin:([^";]+)/.exec(html)![1]!;
    const edges = cards.map((c, i) => autoEdges(`margin:${bodyMargin(renderSlideHtml(c, i, cards.length))}`));
    expect(edges).toEqual([2, 1, 1, 2]);
  });

  // Cormorant's default figures are oldstyle: the 1 has no flag and sits at
  // x-height, so an unqualified display face ships "1password" as
  // "ipassword". The number is the whole point of most of these cards.
  it("sets the display face's numerals lining, not oldstyle", () => {
    const story = renderSlideHtml(cards[1]!, 1, cards.length);
    expect(story).toMatch(/\.display\{[^}]*font-variant-numeric:lining-nums/);
    // The cover hook and the cta ride the same class, so one rule covers all
    // three card shapes.
    expect(renderSlideHtml(cards[0]!, 0, cards.length)).toMatch(/\.display\{[^}]*font-variant-numeric:lining-nums/);
    // Karla body copy and the Space Mono chrome are lining already; asking
    // them too would be a claim no card needs.
    expect(story.match(/font-variant-numeric/g)?.length).toBe(1);
  });

  // Cormorant draws ' and " as upright typewriter primes, the only marks on a
  // card that are not drawn letters. The archive carries 375 of them across
  // its display strings, 33 in the 92px cover hooks.
  it("sets quotation marks in the display face's own, not typewriter primes", () => {
    const cover: CoverCard = { kind: "cover", day: DAY, slot: "am", hook: 'the board calls him a "fine person"' };
    const html = renderSlideHtml(cover, 0, 4);
    expect(html).toContain("the board calls him a \u201cfine person\u201d");
    expect(html).not.toContain("&quot;");
    const story = renderSlideHtml(
      buildCards(DAY, {
        ...POST,
        slides: [{ ...POST.slides[0]!, title: "Nvidia's board opens an investigation", desc: "its users' apps are exposed" }],
      })[1]!,
      1,
      4,
    );
    expect(story).toContain("Nvidia\u2019s board");
    expect(story).toContain("its users\u2019 apps");
    expect(story).not.toContain("&#39;");
  });

  // A quote that opens takes the other glyph, and the only way to tell the two
  // apart is what sits either side of the mark. An elision is not an opening
  // quote however much it looks like one from the left.
  it("opens a quoted phrase, and leaves an elision as an apostrophe", () => {
    const html = renderSlideHtml(
      buildCards(DAY, {
        ...POST,
        slides: [
          {
            ...POST.slides[0]!,
            title: "micron is 'pretty much out of' nand",
            desc: "the tightest supply since the '90s (\"material\" to margins)",
          },
        ],
      })[1]!,
      1,
      4,
    );
    expect(html).toContain("micron is \u2018pretty much out of\u2019 nand");
    expect(html).toContain("since the \u201990s");
    // A bracket opens a quote exactly as a space does.
    expect(html).toContain("(\u201cmaterial\u201d to margins)");
  });

  // The marks are set, not rewritten: the quotes arrive after html escaping has
  // nothing left to do, and an ampersand in the same line still escapes.
  it("escapes the line it has just set", () => {
    const cover: CoverCard = { kind: "cover", day: DAY, slot: "am", hook: 'AT&T\'s "<b>deal</b>"' };
    const html = renderSlideHtml(cover, 0, 4);
    expect(html).toContain("AT&amp;T\u2019s \u201c&lt;b&gt;deal&lt;/b&gt;\u201d");
  });

  // A card is drawn and alt text is spoken, so only the drawing is typeset: the
  // scripted post, the budgets verify.ts measures and the meta.json the sidecar
  // posts stay the ascii they were written in.
  it("leaves the scripted post and its alt text in the ascii they were written in", () => {
    const post: SlidePost = {
      ...POST,
      hook: 'the board calls him a "fine person"',
      slides: [{ ...POST.slides[0]!, title: "Nvidia's board opens an investigation" }],
    };
    const built = buildCards(DAY, post);
    expect((built[0] as CoverCard).hook).toBe('the board calls him a "fine person"');
    expect((built[1] as StoryCard).title).toBe("Nvidia's board opens an investigation");
    expect(slideMeta(DAY, post, built).cards[1]!.alt).toContain("Nvidia's board");
  });

  it("carries no source hostname on story cards", () => {
    const html = renderSlideHtml(cards[1]!, 1, cards.length);
    expect(html).not.toContain("example.com");
  });

  it("renders term footnotes with a mono abbr and a karla gloss, only when a slide has them", () => {
    const withTerms = renderSlideHtml(cards[2]!, 2, cards.length);
    expect(withTerms).toContain(
      '<p><span class="abbr">Chat Control</span> &middot; the EU proposal to scan private messages</p>',
    );
    expect(withTerms).toContain('class="terms"');
    const without = renderSlideHtml(cards[1]!, 1, cards.length);
    expect(without).not.toContain('class="terms"');
  });

  it("embeds the fonts so cards render offline with no fallback", () => {
    const html = renderSlideHtml(cards[0]!, 0, cards.length);
    expect(html.match(/data:font\/woff2;base64,/g)?.length).toBe(4);
    expect(html).toContain("Cormorant Garamond");
    expect(html).not.toContain("fonts.googleapis.com");
  });

  // The sheet is the last look before the sidecar posts, so it frames the
  // rendered pngs rather than the card html they came from: what is on the
  // sheet is what goes out, and the card html never has to leave the build
  // tree. Alt text comes from the same meta the sidecar posts with.
  it("renders a preview sheet framing every card's png", () => {
    const html = renderSheetHtml("2026-07-11 am", slideMeta(DAY, POST, cards).cards);
    expect(html).toContain('src="card-1.png"');
    expect(html).toContain(`src="card-${cards.length}.png"`);
    expect(html).not.toContain(".html");
    expect(html).toContain('alt="sift, Sat, Jul 11:');
    expect(html).toContain("2026-07-11 am");
  });

  it("escapes html in agent-scripted text", () => {
    const cover: CoverCard = { kind: "cover", day: DAY, slot: "am", hook: "a <b>bold</b> claim" };
    const html = renderSlideHtml(cover, 0, 4);
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });

  // The sheet is served from sift.yasint.dev beside the day pages and has to
  // say it is not one; the cards keep the directive too, since a card html is
  // a document wherever it sits. Asserted inside <head>, and over every card
  // kind: the body is chosen per kind, which is where it could get lost.
  it("tells crawlers the cards and the sheet are not pages", () => {
    const head = (html: string) => {
      const end = html.indexOf("</head>");
      expect(end).toBeGreaterThan(0);
      return html.slice(0, end);
    };
    expect(new Set(cards.map((c) => c.kind))).toEqual(new Set(["cover", "story", "cta"]));
    for (const [i, card] of cards.entries()) {
      expect(head(renderSlideHtml(card, i, cards.length))).toContain(
        '<meta name="robots" content="noindex">',
      );
    }
    expect(head(renderSheetHtml("2026-07-11 am", slideMeta(DAY, POST, cards).cards))).toContain(
      '<meta name="robots" content="noindex">',
    );
  });

  it("puts the handle and site on the cta card", () => {
    const html = renderSlideHtml(cards[3]!, 3, 4);
    expect(html).toContain("sift.yasint.dev");
    expect(html).toContain("@sifted.dev");
  });
});
