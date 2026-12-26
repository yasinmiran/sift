import { beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyDigest } from "../src/digest/verify";

const DAY = "2026-07-04";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sift-verify-"));
  mkdirSync(join(root, "digests"), { recursive: true });
  mkdirSync(join(root, "data", "items"), { recursive: true });
  mkdirSync(join(root, "data", "slides"), { recursive: true });
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(
    join(root, "config", "social.json"),
    JSON.stringify({ hashtags: ["#tech", "#ai", "#infosec", "#devtools"] }),
  );
});

const urls = Array.from({ length: 10 }, (_, i) => `https://example.com/story-${i}`);

const writeItems = (day: string, itemUrls: string[], paywalled: string[] = []) =>
  writeFileSync(
    join(root, "data", "items", `${day}.json`),
    JSON.stringify({
      day,
      generatedAt: "2026-07-04T04:00:00.000Z",
      items: itemUrls.map((url, i) => ({
        sourceSlug: "src",
        externalId: String(i),
        title: `t${i}`,
        url,
        paywalled: paywalled.includes(url),
      })),
    }),
  );

const PICK_TAG = "(one of yasin's picks today)";

const digestWith = (
  opts: { front?: string; links?: string[]; threads?: string; hn?: string; tagged?: string[] } = {},
) => {
  const front =
    opts.front ??
    `---\ntitle: "The day's tech, sifted: Jul 4, 2026"\ndescription: "one line"\ndate: "${DAY}"\n---`;
  const links = opts.links ?? urls;
  const hn = opts.hn ?? "\n## Hacker News\n\nThe front page argued about [Story 0](https://example.com/story-0).\n";
  const threads = opts.threads ?? "\n## Threads\n\n- story-0 and story-1 share a vendor.\n";
  return `${front}\n\nWhat matters today.\n\n## AI / LLMs\n\n${links
    .map((u, i) => `- [Story ${i}](${u})${opts.tagged?.includes(u) ? ` ${PICK_TAG}` : ""} matters.`)
    .join("\n")}\n${hn}${threads}`;
};

const writeDigest = (content: string, day = DAY) =>
  writeFileSync(join(root, "digests", `${day}.md`), content);

const slide = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  category: "ai / llms",
  title: `Story ${n - 1} does a thing`,
  desc: "why it matters in one line",
  url: urls[n - 1],
  ...over,
});

const post = (over: Record<string, unknown> = {}) => ({
  slot: "am",
  hook: "apple sues openai over trade secrets",
  caption: "apple sues openai over trade secrets. full digest at sift.yasint.dev (link in bio)",
  hashtags: ["#tech", "#ai", "#infosec"],
  slides: [slide(1), slide(2), slide(3)],
  ...over,
});

const writeSlides = (...posts: Record<string, unknown>[]) =>
  writeFileSync(
    join(root, "data", "slides", `${DAY}.json`),
    JSON.stringify({ day: DAY, posts: posts.length > 0 ? posts : [post()] }),
  );

describe("verifyDigest", () => {
  it("treats pick urls as known links and warns when one is not covered", () => {
    writeItems(DAY, urls);
    mkdirSync(join(root, "data", "picks"), { recursive: true });
    writeFileSync(
      join(root, "data", "picks", `${DAY}.json`),
      JSON.stringify({
        day: DAY,
        items: [
          { url: "https://found.example/a", addedAt: "2026-07-04T09:00:00Z" },
          { url: "https://found.example/missing", addedAt: "2026-07-04T09:00:00Z" },
        ],
      }),
    );
    writeDigest(
      digestWith({
        links: [...urls, "https://found.example/a"],
        tagged: ["https://found.example/a"],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.includes("found.example/a"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("pick not covered: https://found.example/missing"))).toBe(true);
  });

  const writePicks = (day: string, pickUrls: string[]) => {
    mkdirSync(join(root, "data", "picks"), { recursive: true });
    writeFileSync(
      join(root, "data", "picks", `${day}.json`),
      JSON.stringify({
        day,
        items: pickUrls.map((url) => ({ url, addedAt: `${day}T16:40:00Z` })),
      }),
    );
  };

  it("treats yesterday's pick as a known link, not a possible typo", () => {
    writeItems(DAY, urls);
    writePicks("2026-07-03", ["https://found.example/late"]);
    writeDigest(
      digestWith({
        links: [...urls, "https://found.example/late"],
        tagged: ["https://found.example/late"],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.includes("found.example/late"))).toBe(false);
  });

  it("warns when yesterday's pick is still not covered", () => {
    writeItems(DAY, urls);
    writePicks("2026-07-03", ["https://found.example/dropped"]);
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(
      r.warnings.some((w) => w === "pick from 2026-07-03 still not covered: https://found.example/dropped"),
    ).toBe(true);
  });

  it("stays quiet when an earlier digest already covered yesterday's pick", () => {
    writeItems(DAY, urls);
    writePicks("2026-07-03", ["https://found.example/late"]);
    writeDigest(
      digestWith({ links: [...urls, "https://found.example/late"], tagged: ["https://found.example/late"] }),
      "2026-07-03",
    );
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("still not covered"))).toBe(false);
  });

  it("warns when a linked pick does not carry the picks tag", () => {
    writeItems(DAY, urls);
    writePicks(DAY, ["https://found.example/a"]);
    writeDigest(digestWith({ links: [...urls, "https://found.example/a"] }));
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.startsWith("pick linked without its tag: https://found.example/a"))).toBe(
      true,
    );
  });

  it("warns when a link the day's items flag as paywalled carries no badge", () => {
    writeItems(DAY, urls, [urls[3]!]);
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.startsWith(`paywalled link without its badge: ${urls[3]}`))).toBe(true);
  });

  it("stays quiet on a paywalled link that carries the badge", () => {
    writeItems(DAY, urls, [urls[3]!]);
    writeDigest(
      digestWith({
        links: urls,
      }).replace(`[Story 3](${urls[3]}) matters.`, `[Story 3](${urls[3]}) (paywalled) matters.`),
    );
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("paywalled link without its badge"))).toBe(false);
  });

  it("reads a badge written a few words into the sentence, not only flush against the link", () => {
    // 2026-11-09's bloomberg entry put it 16 characters on: "...to track users
    // (paywalled).", which is the one of the archive's ten that is not flush.
    writeItems(DAY, urls, [urls[3]!]);
    writeDigest(
      digestWith().replace(
        `[Story 3](${urls[3]}) matters.`,
        `[Story 3](${urls[3]}) to track users (paywalled).`,
      ),
    );
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("paywalled link without its badge"))).toBe(false);
  });

  it("asks per link, so one badge in a paragraph does not cover the other paywalled link", () => {
    // The shape 2026-11-03 and 2026-11-12 both publish: one Hacker News
    // paragraph, two paywalled links. Both orders, because each one pins a
    // different edge of the window. Badge first catches a check that asks
    // whether the block holds the word anywhere; badge second catches a
    // forward window that runs on past the next link and borrows its badge.
    writeItems(DAY, urls, [urls[0]!, urls[1]!]);
    const paragraph = (first: string, second: string) =>
      digestWith({
        hn: `\n## Hacker News\n\nThe front page argued about [Story 0](${urls[0]})${first} and [Story 1](${urls[1]})${second}\n`,
      });
    const unbadged = () =>
      verifyDigest(root, DAY).warnings.filter((w) => w.includes("paywalled link without its badge"));

    writeDigest(paragraph(" (paywalled)", " too."));
    expect(unbadged()).toHaveLength(1);
    expect(unbadged()[0]).toContain(urls[1]!);

    writeDigest(paragraph("", " (paywalled) too."));
    expect(unbadged()).toHaveLength(1);
    expect(unbadged()[0]).toContain(urls[0]!);
  });

  it("sees a link wrapped in emphasis, badged or not", () => {
    // Both directions, because the silent half alone is also what a walk that
    // never looks inside <em> would produce: it would not find the link at
    // all and would warn about nothing either way.
    writeItems(DAY, urls, [urls[3]!]);
    const emphasised = (tail: string) =>
      digestWith().replace(`- [Story 3](${urls[3]}) matters.`, `- *[Story 3](${urls[3]})*${tail}`);
    writeDigest(emphasised(" (paywalled) matters."));
    expect(
      verifyDigest(root, DAY).warnings.some((w) => w.includes("paywalled link without its badge")),
    ).toBe(false);
    writeDigest(emphasised(" matters."));
    expect(
      verifyDigest(root, DAY).warnings.some((w) => w.startsWith(`paywalled link without its badge: ${urls[3]}`)),
    ).toBe(true);
  });

  it("does not take a badge from the block after the link", () => {
    writeItems(DAY, urls, [urls[3]!]);
    writeDigest(
      digestWith().replace(
        `- [Story 3](${urls[3]}) matters.`,
        `- [Story 3](${urls[3]}) matters.\n- (paywalled) sits on the next entry.`,
      ),
    );
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.startsWith(`paywalled link without its badge: ${urls[3]}`))).toBe(true);
  });

  it("says nothing about an unbadged link the items do not flag", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("paywalled link without its badge"))).toBe(false);
  });

  it("reads the tag on the pick's own entry, not anywhere in the digest", () => {
    writeItems(DAY, urls);
    writePicks(DAY, ["https://found.example/a"]);
    // The tag lands on a neighbouring entry: the file holds the words and the
    // pick's own entry still publishes without them.
    writeDigest(digestWith({ links: [...urls, "https://found.example/a"], tagged: [urls[0]!] }));
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("pick linked without its tag"))).toBe(true);
  });

  it("accepts the tag written with a typographic apostrophe", () => {
    writeItems(DAY, urls);
    writePicks(DAY, ["https://found.example/a"]);
    writeDigest(
      `---\ntitle: "The day's tech, sifted: Jul 4, 2026"\ndescription: "one line"\ndate: "${DAY}"\n---\n\nWhat matters today.\n\n## AI / LLMs\n\n${[
        ...urls.map((u, i) => `- [Story ${i}](${u}) matters.`),
        `- [The find](https://found.example/a) (one of yasin\u2019s picks today) matters.`,
      ].join(
        "\n",
      )}\n\n## Hacker News\n\nThe front page argued about [Story 0](https://example.com/story-0).\n\n## Threads\n\n- story-0 and story-1 share a vendor.\n`,
    );
    const r = verifyDigest(root, DAY);
    expect(r.warnings.some((w) => w.includes("pick linked without its tag"))).toBe(false);
  });

  it("warns when yesterday's pick is covered today without the tag", () => {
    writeItems(DAY, urls);
    writePicks("2026-07-03", ["https://found.example/late"]);
    writeDigest(digestWith({ links: [...urls, "https://found.example/late"] }));
    const r = verifyDigest(root, DAY);
    expect(
      r.warnings.some((w) => w.startsWith("pick linked without its tag: https://found.example/late")),
    ).toBe(true);
  });

  it("passes over a malformed yesterday picks file", () => {
    writeItems(DAY, urls);
    mkdirSync(join(root, "data", "picks"), { recursive: true });
    writeFileSync(join(root, "data", "picks", "2026-07-03.json"), "{ not json");
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("fails on a malformed picks file", () => {
    writeItems(DAY, urls);
    mkdirSync(join(root, "data", "picks"), { recursive: true });
    writeFileSync(join(root, "data", "picks", `${DAY}.json`), JSON.stringify({ day: DAY, items: "nope" }));
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("picks");
  });

  it("passes a well-formed digest whose links all come from the day's items", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("fails on unclosed pen marks but not on prose parens", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ threads: "\n## Threads\n\n- a ==real (nested (parens)) deal== here.\n" }));
    expect(verifyDigest(root, DAY).errors).toEqual([]);
    writeDigest(digestWith({ threads: "\n## Threads\n\n- an ==unclosed mark here.\n" }));
    expect(verifyDigest(root, DAY).errors[0]).toContain("==");
    writeDigest(digestWith({ threads: "\n## Threads\n\n- a ((dangling circle here.\n" }));
    expect(verifyDigest(root, DAY).errors[0]).toContain("((");
  });

  it("warns when marks are overused and ignores == inside link urls", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({
        threads:
          "\n## Threads\n\n- ==one== ==two== ==three== ((four)) connect via [x](https://e.com/?t=YWJjZA==).\n",
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.includes("marks"))).toBe(true);
  });

  it("warns on a pen mark that lands on link text, in either nesting", () => {
    writeItems(DAY, urls);
    const onLinkText = (line: string): string[] => {
      writeDigest(digestWith({ threads: `\n## Threads\n\n- ${line}\n` }));
      return verifyDigest(root, DAY).warnings.filter((w) => w.startsWith("pen mark on link text"));
    };
    // <mark> inside <a>, which is the whole of what the archive does
    expect(onLinkText("the [==$42B== net loss](https://example.com/story-0) is the number.")).toEqual([
      expect.stringContaining("==$42B=="),
    ]);
    // <mark> around <a> renders the same, so it warns the same. The url is
    // already stripped by the time the mark is read, hence the bare ]().
    expect(onLinkText("the ==[$42B](https://example.com/story-0)== net loss.")).toEqual([
      expect.stringContaining("==[$42B]()=="),
    ]);
    // a circle is the same mark in a different shape
    expect(onLinkText("the [((first))](https://example.com/story-0) of its kind.")).toHaveLength(1);
    // A mark beside a link on the same line keeps its emphasis and stays
    // quiet, on either side, and a == inside a url is not a mark at all.
    expect(onLinkText("==$42B== of it, per [the filing](https://example.com/story-0).")).toEqual([]);
    expect(onLinkText("[the filing](https://example.com/story-0) puts it at ==$42B==.")).toEqual([]);
    expect(onLinkText("==$42B==, sourced [here](https://example.com/story-0?t=YWJjZA==).")).toEqual([]);
  });

  it("fails on pen marks in the frontmatter", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({
        front: `---\ntitle: "The day's tech, sifted: Jul 4, 2026"\ndescription: "a ==marked== line"\ndate: "${DAY}"\n---`,
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("description");
  });

  it("allows yaml quote escapes but fails on ones the site renders literally", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({
        front: `---\ntitle: "The day's tech, sifted: Jul 4, 2026"\ndescription: "thinks \\"blackmail\\" quietly"\ndate: "${DAY}"\n---`,
      }),
    );
    expect(verifyDigest(root, DAY).errors).toEqual([]);
    writeDigest(
      digestWith({
        front: `---\ntitle: "The day's tech, sifted: Jul 4, 2026"\ndescription: "line one\\nline two"\ndate: "${DAY}"\n---`,
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("description");
    expect(r.errors[0]).toContain("escape");
  });

  it("fails when the digest file does not exist", () => {
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("does not exist");
  });

  it("fails on missing frontmatter keys and a date/filename mismatch", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ front: `---\ntitle: "t"\ndate: "2026-07-03"\n---` }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("description"));
    expect(r.errors).toContainEqual(expect.stringContaining("2026-07-03"));
  });

  it("fails on non-http links", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ links: [...urls, "digests/2026-07-03.md"] }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("digests/2026-07-03.md"));
  });

  // The error above reads the scheme once, as a binary, so http and https both
  // pass it. 3 of the archive's 1,863 published links are http, on three
  // separate days, and the day page serving them is https: a navigation rather
  // than a subresource, so no browser blocks it and nothing but the host's own
  // redirect encrypts it.
  it("warns on a plain http link without failing the digest over it", () => {
    const plain = "http://www.righto.com/2026/12/navajo-chip-weaving-lm100.html";
    writeItems(DAY, [...urls, plain]);
    writeDigest(digestWith({ links: [...urls, plain] }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining(`plain http link: ${plain}`)]);
  });

  // The scheme, not the substring: every other link the archive publishes is
  // https and starts with the same four characters, so a rule that matched
  // them would fire 1,860 times a month and mean nothing.
  it("says nothing about an https link", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.warnings).toEqual([]);
  });

  // Read at the start of the url, not anywhere in it: a wayback-style citation
  // carries the original http url inside an https one, and the reader reaches
  // it over https. The archive holds none, which is why the mutation that
  // matched the substring survived the sweep until this case.
  it("reads the scheme at the start, so a nested http inside an https url is not one", () => {
    const wayback = "https://web.archive.org/web/2026/http://www.righto.com/a.html";
    writeItems(DAY, [...urls, wayback]);
    writeDigest(digestWith({ links: [...urls, wayback] }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.warnings).toEqual([]);
  });

  it("warns once per http url however often the digest links it", () => {
    const plain = "http://github.com/google-deepmind/formal-papers";
    writeItems(DAY, [...urls, plain]);
    writeDigest(digestWith({ links: [...urls, plain, plain] }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.warnings.filter((w) => w.startsWith("plain http link:"))).toHaveLength(1);
  });

  it("warns on links that match no item url, tolerating trailing slashes", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ links: [...urls.slice(1), `${urls[0]}/`, "https://elsewhere.org/primary"] }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([expect.stringContaining("https://elsewhere.org/primary")]);
  });

  it("warns once per unknown url however often the digest links it, and says how often", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({
        links: [
          ...urls,
          "https://elsewhere.org/primary",
          "https://elsewhere.org/primary/",
          "https://elsewhere.org/primary",
          "https://elsewhere.org/other",
        ],
      }),
    );
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([
      "link not found in the day's items (primary source or typo?): https://elsewhere.org/primary (linked 3x)",
      "link not found in the day's items (primary source or typo?): https://elsewhere.org/other",
    ]);
  });

  it("counts a bare url the renderer autolinks, and says it reads as a url", () => {
    writeItems(DAY, urls);
    // 2026-09-19's shape: the Hacker News section wrote its stories as
    // "title (https://url)". marked autolinks those, so the page publishes
    // links the `](url)` form never mentions.
    writeDigest(
      digestWith({
        hn: `\n## Hacker News\n\nA poster essay (${urls[0]}) topped the day; a stray one (https://elsewhere.org/bare) did not.\n`,
      }),
    );
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    // Both are named, and the one outside the day's items is cross-checked
    // like any other link, which is the check it used to be spared.
    expect(r.warnings).toEqual([
      expect.stringContaining(`bare url as link text: ${urls[0]}`),
      expect.stringContaining("bare url as link text: https://elsewhere.org/bare"),
      expect.stringContaining(
        "link not found in the day's items (primary source or typo?): https://elsewhere.org/bare",
      ),
    ]);
  });

  it("warns on a url written as its own link text, and stays quiet when the link carries words", () => {
    writeItems(DAY, urls);
    const bare = (line: string): string[] => {
      writeDigest(digestWith({ threads: `\n## Threads\n\n- ${line}\n` }));
      return verifyDigest(root, DAY).warnings.filter((w) => w.startsWith("bare url as link text"));
    };
    // Written out, the url is a link the regex already saw; the reader still
    // gets a url where the words should be, so it warns the same.
    expect(bare(`the source is [${urls[0]}](${urls[0]}).`)).toEqual([expect.stringContaining(urls[0]!)]);
    // A link carrying words is the normal case, and a url set as code is not
    // a link at all: neither is the renderer's doing to report.
    expect(bare(`the source is [the filing](${urls[0]}).`)).toEqual([]);
    expect(bare(`the source is \`${urls[0]}\`.`)).toEqual([]);
  });

  it("warns on an entry that carries no link, naming the entry", () => {
    writeItems(DAY, urls);
    // 2026-09-09's shape: a follow-up to a previous day's story, written as an
    // entry of its own and citing nothing.
    writeDigest(
      digestWith({
        links: urls.slice(0, 3),
      }).replace(
        "## Hacker News",
        "- The Navier-Stokes announcement named its cost: roughly 130 billion tokens and $40 million in compute.\n\n## Hacker News",
      ),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.startsWith("entry carries no link"))).toEqual([
      'entry carries no link: "The Navier-Stokes announcement named its cost: roughly 130 billion tok…"; every entry links inline to its best source url (AGENTS.md)',
    ]);
  });

  it("asks it of an entry only, not of a Threads or Hacker News bullet", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({
        links: urls.slice(0, 3),
        hn: "\n## Hacker News\n\n- the front page argued about rust, again.\n",
        threads: "\n## Threads\n\n- story-0 and story-1 share a vendor.\n",
      }).replace("## Hacker News", "- Bitget's hack (above) hit hot and warm wallets.\n\n## Hacker News"),
    );
    const r = verifyDigest(root, DAY);
    // One warning for the entry, and the two link-free bullets below it stay
    // quiet: Threads names the entries it connects, and the Hacker News
    // section is a summary of stories the digest links above.
    expect(r.warnings.filter((w) => w.startsWith("entry carries no link"))).toEqual([
      // The verifier reads the rendered html, where the apostrophe is the
      // page's typographic one.
      expect.stringContaining("Bitget\u2019s hack (above) hit hot and warm wallets."),
    ]);
  });

  it("counts a bare url the renderer autolinks as the entry's link", () => {
    writeItems(DAY, urls);
    // Pinning, not proving: it passes against the unfixed source too. The
    // point is the instrument, the rendered html rather than the `](url)`
    // form, so an entry whose source is written out still has a link.
    writeDigest(
      digestWith({ links: urls.slice(0, 3) }).replace(
        "## Hacker News",
        `- The filing is worth reading in full (${urls[4]}).\n\n## Hacker News`,
      ),
    );
    const r = verifyDigest(root, DAY);
    expect(r.warnings.filter((w) => w.startsWith("entry carries no link"))).toEqual([]);
  });

  it("remembers an earlier day's bare url when checking for a repeat", () => {
    writeItems(DAY, urls);
    writeDigest(
      digestWith({ links: [urls[1]!], hn: `\n## Hacker News\n\nIt ran first here (${urls[0]}).\n` }),
      "2026-07-02",
    );
    writeDigest(digestWith());
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining(`already digested on 2026-07-02: ${urls[0]}`));
  });

  it("names a story carried over from a recent day instead of calling it a typo", () => {
    writeItems(DAY, urls);
    writeItems("2026-07-02", ["https://elsewhere.org/carried"]);
    writeDigest(
      digestWith({ links: [...urls, "https://elsewhere.org/carried", "https://elsewhere.org/never"] }),
    );
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([
      "carried over from 2026-07-02's items, not today's: https://elsewhere.org/carried",
      "link not found in the day's items (primary source or typo?): https://elsewhere.org/never",
    ]);
  });

  it("looks back exactly as far as the pipeline's dedup horizon", () => {
    writeItems(DAY, urls);
    writeItems("2026-06-27", ["https://elsewhere.org/inside"]);
    writeItems("2026-06-26", ["https://elsewhere.org/outside"]);
    writeDigest(
      digestWith({ links: [...urls, "https://elsewhere.org/inside", "https://elsewhere.org/outside"] }),
    );
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.warnings).toEqual([
      "carried over from 2026-06-27's items, not today's: https://elsewhere.org/inside",
      "link not found in the day's items (primary source or typo?): https://elsewhere.org/outside",
    ]);
  });

  it("admits a hacker news permalink from a recent day the same way", () => {
    writeItems(DAY, urls);
    writeFileSync(
      join(root, "data", "items", "2026-07-03.json"),
      JSON.stringify({
        day: "2026-07-03",
        generatedAt: "2026-07-03T04:00:00.000Z",
        items: [{ sourceSlug: "hacker-news", externalId: "49574167", title: "argued", url: "https://blog.example/post" }],
      }),
    );
    writeDigest(digestWith({ links: [...urls, "https://news.ycombinator.com/item?id=49574167"] }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.warnings).toEqual([
      "carried over from 2026-07-03's items, not today's: https://news.ycombinator.com/item?id=49574167",
    ]);
  });

  it("reads a hacker news permalink as the ingested story it points at", () => {
    writeFileSync(
      join(root, "data", "items", `${DAY}.json`),
      JSON.stringify({
        day: DAY,
        generatedAt: "2026-07-04T04:00:00.000Z",
        items: [
          ...urls.map((url, i) => ({ sourceSlug: "src", externalId: String(i), title: `t${i}`, url })),
          {
            sourceSlug: "hacker-news",
            externalId: "49574167",
            title: "the front page argued",
            url: "https://blog.example/post",
          },
        ],
      }),
    );
    writeDigest(
      digestWith({
        links: [
          ...urls,
          "https://news.ycombinator.com/item?id=49574167",
          "https://news.ycombinator.com/item?id=1",
        ],
      }),
    );
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    // id=1 is another source's externalId, not an ingested hn story, so it
    // stays a warning; only hacker-news items unlock the permalink form.
    expect(r.warnings).toEqual([expect.stringContaining("item?id=1")]);
  });

  it("warns when the Threads or Hacker News section is missing and when the digest is thin", () => {
    writeItems(DAY, urls.slice(0, 2));
    writeDigest(digestWith({ links: urls.slice(0, 2), threads: "", hn: "" }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining("Threads"));
    expect(r.warnings).toContainEqual(expect.stringContaining("Hacker News"));
    expect(r.warnings).toContainEqual(expect.stringContaining("2 links"));
  });

  // AGENTS.md budgets the lead at 2-3 sentences and 10 of the 32 archived
  // days run past it, so the count is the gate and the two ways of
  // miscounting it are the tests: the label's own stop, and the full stop
  // that closes an abbreviation rather than a sentence.
  describe("the lead's sentence count", () => {
    const withLead = (lead: string) => digestWith().replace("What matters today.", lead);
    const leadWarning = (lead: string): string[] => {
      writeItems(DAY, urls);
      writeDigest(withLead(lead));
      writeSlides();
      const r = verifyDigest(root, DAY);
      expect(r.ok).toBe(true);
      return r.warnings.filter((w) => w.includes("the lead runs"));
    };

    it("warns past three, naming the count", () => {
      expect(
        leadWarning(
          "**What matters today:** Nvidia reinstated its chief executive. The board said the risk was cleared. Two large deals followed. A short seller knocked 6% off AMD.",
        ),
      ).toEqual([expect.stringContaining("the lead runs 4 sentences")]);
    });

    it("stays quiet at three", () => {
      expect(
        leadWarning(
          "**What matters today:** Nvidia reinstated its chief executive. The board said the risk was cleared. Two large deals followed.",
        ),
      ).toEqual([]);
    });

    // 2026-11-23's own lead, compliant at 3: a counter that reads every full
    // stop as a sentence boundary makes it 4 and warns on a day that obeys
    // the rule.
    it("does not count the full stop that closes an abbreviation", () => {
      expect(
        leadWarning(
          "**What matters today:** Nvidia's board reinstated Jensen Huang, saying senior levels of the U.S. government assured it his return poses no risk, per Dr. Chen. Amazon is taking most of Decart for approx. $7.5B. Two more deals followed.",
        ),
      ).toEqual([]);
    });

    // The words announcing the lead are not one of its sentences. Written
    // unbolded, the way this file's own fixture writes them, the label's stop
    // is followed by a space and otherwise spends one of the day's three.
    it("does not count the label's own stop", () => {
      expect(
        leadWarning(
          "What matters today. Nvidia reinstated its chief executive. The board said the risk was cleared. Two large deals followed.",
        ),
      ).toEqual([]);
    });

    // A lead that trails off still said its last thing, so the clause after
    // the final stop is a sentence and the fourth one here is over budget.
    it("counts a closing clause that carries no terminator", () => {
      expect(
        leadWarning(
          "**What matters today:** Nvidia reinstated its chief executive. The board said the risk was cleared. Two large deals followed. And by evening Anthropic was said to be weighing an IPO price above its range",
        ),
      ).toEqual([expect.stringContaining("the lead runs 4 sentences")]);
    });
  });

  // AGENTS.md caps Threads at "3-6 bullets" and 6 of the 32 archived days run
  // past it, median 6, two days at 8. The count is the gate; the ways of
  // miscounting it are the tests: the entries above the section, and a thread
  // that carries a sub-list.
  describe("the Threads bullet count", () => {
    const threadsWarning = (threads: string): string[] => {
      writeItems(DAY, urls);
      writeDigest(digestWith({ threads }));
      writeSlides();
      const r = verifyDigest(root, DAY);
      expect(r.ok).toBe(true);
      return r.warnings.filter((w) => w.includes("Threads runs"));
    };
    const bullets = (n: number) =>
      `\n## Threads\n\n${Array.from({ length: n }, (_, i) => `- thread ${i} ties two stories together.`).join("\n")}\n`;

    it("warns past six, naming the count", () => {
      expect(threadsWarning(bullets(7))).toEqual([expect.stringContaining("Threads runs 7 bullets")]);
    });

    it("stays quiet at six", () => {
      expect(threadsWarning(bullets(6))).toEqual([]);
    });

    // No lower bound: AGENTS.md lets the section be skipped when nothing
    // genuinely connects, so a thin Threads is the digest agent's call and
    // the missing-section warning covers the absent one.
    it("stays quiet under three", () => {
      expect(threadsWarning(bullets(2))).toEqual([]);
    });

    // The ten entries the fixture writes above the section are bullets too,
    // and a count that reads the whole body instead of the section would warn
    // on every day the digest has ever shipped.
    it("counts the section's own bullets, not the day's entries", () => {
      expect(threadsWarning(bullets(4))).toEqual([]);
    });

    // A thread that spells itself out in sub-points is still one thread, so
    // only the top-level items count.
    it("does not count a thread's sub-list", () => {
      expect(
        threadsWarning(`${bullets(6)}  - one of the pair, spelled out.\n  - the other one.\n`),
      ).toEqual([]);
    });
  });

  it("warns on em and en dashes in the body", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ threads: "\n## Threads\n\n- story-0 — story-1, via – a vendor.\n" }));
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([expect.stringContaining("em/en dashes")]);
  });

  it("warns when the items file is missing instead of failing", () => {
    writeDigest(digestWith());
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([expect.stringContaining("cannot cross-check")]);
  });

  it("warns when the day has no carousel script", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining("data/slides"));
  });

  it("fails a caption that skips the pointer home, links raw or @-mentions", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ caption: "apple sues openai, see https://example.com and thanks @openai" }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("point home"));
    expect(r.errors).toContainEqual(expect.stringContaining("raw url"));
    expect(r.errors).toContainEqual(expect.stringContaining("@-mentions"));
  });

  it("fails hashtags outside the pool, bad format, wrong count or duplicates", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ hashtags: ["#Tech!", "#notinpool"] }));
    let r = verifyDigest(root, DAY);
    expect(r.errors).toContainEqual(expect.stringContaining("not lowercase"));
    expect(r.errors).toContainEqual(expect.stringContaining("never invent one"));
    expect(r.errors).toContainEqual(expect.stringContaining("pick 3-6"));
    writeSlides(post({ hashtags: ["#tech", "#tech", "#ai"] }));
    r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([expect.stringContaining("duplicate hashtags")]);
  });

  it("warns on uppercase, emoji and foreign domains in the caption", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({ caption: "Apple sues OpenAI 🚨 via bloomberg.com. full digest at sift.yasint.dev (link in bio)" }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining("uppercase"));
    expect(r.warnings).toContainEqual(expect.stringContaining("emoji"));
    expect(r.warnings).toContainEqual(expect.stringContaining("bloomberg.com"));
  });

  it("fails an over-long caption and surfaces a malformed slides file", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ caption: `${"a".repeat(500)}. full digest at sift.yasint.dev (link in bio)` }));
    expect(verifyDigest(root, DAY).errors).toEqual([expect.stringContaining("546")]);
    writeSlides(post({ hashtags: "nope" }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining("data/slides")]);
  });

  it("names the file on json syntax errors instead of a bare parse error", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeFileSync(join(root, "data", "slides", `${DAY}.json`), '{"day": "2026-07-04",}');
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringMatching(/data\/slides\/2026-07-04\.json: invalid json/)]);
  });

  it("errors on an unreadable items file instead of crashing", () => {
    writeFileSync(join(root, "data", "items", `${DAY}.json`), "not json");
    writeDigest(digestWith());
    writeSlides();
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining(`data/items/${DAY}.json`)]);
  });

  it("errors on a corrupt hashtag pool instead of blaming the caption", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides();
    writeFileSync(join(root, "config", "social.json"), JSON.stringify({ pool: ["#tech"] }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining("config/social.json")]);
    expect(r.errors[0]).not.toContain("never invent one");
  });

  it("fails a url repeated within one post", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ slides: [slide(1), slide(2), slide(3, { url: `${urls[0]}/` })] }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining("already on this post")]);
  });

  it("measures title and desc length with pen-mark syntax stripped", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    const visible118 = `${"t".repeat(100)} ${"u".repeat(17)}`;
    writeSlides(post({ slides: [slide(1, { title: `==${visible118.slice(0, 20)}== ${visible118.slice(21)}` }), slide(2), slide(3)] }));
    expect(verifyDigest(root, DAY).errors).toEqual([]);
    writeSlides(post({ slides: [slide(1, { title: "t".repeat(121) }), slide(2), slide(3)] }));
    expect(verifyDigest(root, DAY).errors).toEqual([expect.stringContaining("amputated past 120")]);
  });

  it("does not flag emails or version pins as @-mentions", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({ caption: "questions to me@yasint.dev, node@24 ships. full digest at sift.yasint.dev (link in bio)" }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
  });

  it("does not warn on .js product names in the caption", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ caption: "node.js turns 20. full digest at sift.yasint.dev (link in bio)" }));
    expect(verifyDigest(root, DAY).warnings).toEqual([]);
  });

  it("downgrades an orphaned am slide url to a warning once pm exists", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    const orphan = { number: 1, category: "ai / llms", title: "Gone story", desc: "dropped by the rewrite", url: "https://gone.example/x" };
    writeSlides(post({ slides: [orphan, slide(2), slide(3)] }));
    expect(verifyDigest(root, DAY).ok).toBe(false);
    writeSlides(
      post({ slides: [orphan, slide(2), slide(3)] }),
      post({ slot: "pm", slides: [slide(1, { url: urls[3] }), slide(2, { url: urls[4] }), slide(3, { url: urls[5] })] }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContainEqual(expect.stringContaining("am slide url no longer linked"));
  });

  it("fails an over-long category and warns on dashes or emoji on cards", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({
        slides: [
          slide(1, { category: "a very long category label that wraps" }),
          slide(2, { desc: "a dash — here" }),
          slide(3, { desc: "an emoji 🚨 here" }),
        ],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([expect.stringContaining("header fits 28")]);
    expect(r.warnings).toContainEqual(expect.stringContaining("em/en dash on the card"));
    expect(r.warnings).toContainEqual(expect.stringContaining("emoji on the card"));
  });

  it("fails a slide whose url the digest never linked", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ slides: [slide(1), slide(2), slide(3, { url: "https://invented.example/x" })] }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining("slides only carry digested stories")]);
  });

  it("fails a pm slide that repeats an am story but passes a fresh pm post", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post(),
      post({ slot: "pm", slides: [slide(1, { number: 1, url: urls[3] }), slide(2, { url: urls[4] }), slide(3, { url: urls[0] })] }),
    );
    let r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringContaining("repeats an am story")]);
    writeSlides(
      post(),
      post({ slot: "pm", slides: [slide(1, { url: urls[3] }), slide(2, { url: urls[4] }), slide(3, { url: urls[5] })] }),
    );
    r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([]);
  });

  it("fails slide text that would render broken: overflow, markdown, unclosed marks, cased category", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({
        slides: [
          slide(1, { title: "x".repeat(130) }),
          slide(2, { desc: `see [the docs](https://e.com) for **more** ${"y".repeat(80)}` }),
          slide(3, { desc: "an ==unclosed mark here", category: "AI / LLMs" }),
        ],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("amputated past 120"));
    expect(r.errors).toContainEqual(expect.stringContaining("amputated past 110"));
    expect(r.errors).toContainEqual(expect.stringContaining("markdown"));
    expect(r.errors).toContainEqual(expect.stringContaining("unclosed pen mark"));
    expect(r.errors).toContainEqual(expect.stringContaining("category must be lowercase"));
  });

  it("fails circle marks on slides and warns on a copied hook", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({
        hook: "Story 0 does a thing",
        slides: [slide(1, { desc: "up for ((six months))" }), slide(2), slide(3)],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toEqual([expect.stringContaining("circle marks are digest ink")]);
    expect(r.warnings).toContainEqual(expect.stringContaining("hook duplicates slide 1"));
  });

  it("gates term footnotes: on-slide abbr, gloss length, plain words, max 2", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({
        slides: [
          slide(1, { title: "A CISA leak", terms: [{ abbr: "CISA", gloss: "the US government's civilian cyber-defense agency" }] }),
          slide(2),
          slide(3),
        ],
      }),
    );
    expect(verifyDigest(root, DAY).errors).toEqual([]);
    writeSlides(
      post({
        slides: [
          slide(1, {
            terms: [
              { abbr: "SAML", gloss: "x" },
              { abbr: "Story", gloss: "y".repeat(71) },
              { abbr: "Story", gloss: "has ==marks==" },
            ],
          }),
          slide(2),
          slide(3),
        ],
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.errors).toContainEqual(expect.stringContaining("3 terms"));
    expect(r.errors).toContainEqual(expect.stringContaining("SAML does not appear"));
    expect(r.errors).toContainEqual(expect.stringContaining("footnotes fit 70"));
    expect(r.errors).toContainEqual(expect.stringContaining("plain words only"));
  });

  it("fails pen marks in the hook and posts outside 3-8 slides, warns past 3 slide marks", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ hook: "a ==marked== hook", slides: [slide(1), slide(2)] }));
    let r = verifyDigest(root, DAY);
    expect(r.errors).toContainEqual(expect.stringContaining("pen marks belong on slides only"));
    expect(r.errors).toContainEqual(expect.stringContaining("3-8 stories"));
    writeSlides(
      post({
        slides: [
          slide(1, { desc: "==one== and ==two==" }),
          slide(2, { desc: "==three== underlined" }),
          slide(3, { desc: "==four== underlined" }),
        ],
      }),
    );
    r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining("4 pen marks"));
  });

  it("warns on links already used by an earlier digest, ignoring later ones", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith({ links: [urls[0]!], hn: "" }), "2026-07-02");
    writeDigest(digestWith({ links: [`${urls[1]}/`], hn: "" }), "2026-07-03");
    writeDigest(digestWith({ links: [urls[2]!], hn: "" }), "2026-07-05");
    writeDigest(digestWith());
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(expect.stringContaining(`already digested on 2026-07-02: ${urls[0]}`));
    expect(r.warnings).toContainEqual(expect.stringContaining(`already digested on 2026-07-03: ${urls[1]}`));
    expect(r.warnings).not.toContainEqual(expect.stringContaining(urls[2]!));
  });

  it("fails on a themed section with no entries, naming it", () => {
    writeItems(DAY, urls);
    // 2026-10-12's shape exactly: `## Elsewhere` written and never filled, so
    // the page names a section and hands the reader the next heading.
    writeDigest(digestWith().replace("## Hacker News", "## Elsewhere\n\n## Hacker News"));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    // Only Elsewhere: the list sections and the prose Hacker News section both
    // count as content, which is why the check reads the rendered body rather
    // than counting list items.
    expect(r.errors.filter((e) => e.includes("carries no entries"))).toEqual([
      'section "Elsewhere" carries no entries; a digest holds only sections with content (AGENTS.md)',
    ]);
  });

  it("catches an empty section at the end of the body", () => {
    writeItems(DAY, urls);
    writeDigest(`${digestWith({ threads: "" })}\n## Threads\n`);
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining('section "Threads" carries no entries'));
  });

  // The seven gates below fired nowhere in the suite before these tests: the
  // measurement was a log of every message verifyDigest produced across a full
  // run, matched back to the push sites in verify.ts. A gate nothing exercises
  // is a gate nothing holds, and these are the last ones between a malformed
  // day and a carousel that auto-posts without review.

  it("fails a digest with no frontmatter block at all", () => {
    writeItems(DAY, urls);
    writeSlides();
    // Not the same branch as a block that is present and short of keys: the
    // parser returns no meta, so every per-key check is skipped and this is the
    // only thing left to say.
    writeDigest(digestWith().replace(/^---[\s\S]*?---\n/, ""));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual("missing frontmatter block");
    expect(r.errors).not.toContainEqual(expect.stringContaining("frontmatter is missing"));
  });

  it("fails a digest whose body is empty under good frontmatter", () => {
    writeItems(DAY, urls);
    writeSlides();
    writeDigest(`---\ntitle: "t"\ndescription: "d"\ndate: "${DAY}"\n---\n\n   \n`);
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual("digest body is empty");
    // The no-links error is gated on a body existing, so an empty day says one
    // thing rather than two.
    expect(r.errors).not.toContainEqual("digest has no inline links");
  });

  it("fails a body that carries prose but no inline link", () => {
    writeItems(DAY, urls);
    writeSlides();
    writeDigest(
      `---\ntitle: "t"\ndescription: "d"\ndate: "${DAY}"\n---\n\nWhat matters today.\n\n## AI / LLMs\n\n- Story 0 matters, and names no source.\n`,
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual("digest has no inline links");
  });

  it("warns past sixty links, the ceiling opposite the thin-digest floor", () => {
    const many = Array.from({ length: 61 }, (_, i) => `https://example.com/long-${i}`);
    writeItems(DAY, many);
    writeDigest(digestWith({ links: many, hn: "\n## Hacker News\n\nThe front page was quiet.\n" }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual("61 links; the digest should be readable in one sitting");
    // Sixty is inside the ceiling, so the warning is about the sixty-first.
    writeItems(DAY, many.slice(0, 60));
    writeDigest(
      digestWith({ links: many.slice(0, 60), hn: "\n## Hacker News\n\nThe front page was quiet.\n" }),
    );
    expect(verifyDigest(root, DAY).warnings).not.toContainEqual(expect.stringContaining("one sitting"));
  });

  it("fails a caption carrying a backslash escape", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({
        caption: "apple sues openai; filings sit under docs\\legal. full digest at sift.yasint.dev (link in bio)",
      }),
    );
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("caption has a backslash escape"));
  });

  it("fails a hook past the cover's 120 characters", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(post({ hook: "a".repeat(121) }));
    const r = verifyDigest(root, DAY);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.stringContaining("hook is 121 chars; the cover fits 120"));
    // 120 is the fit, not the break.
    writeSlides(post({ hook: "a".repeat(120) }));
    expect(verifyDigest(root, DAY).errors).toEqual([]);
  });

  it("warns on an em or en dash in the caption and in the hook", () => {
    writeItems(DAY, urls);
    writeDigest(digestWith());
    writeSlides(
      post({ caption: "apple sues openai — trade secrets. full digest at sift.yasint.dev (link in bio)" }),
    );
    expect(verifyDigest(root, DAY).warnings).toContainEqual(
      expect.stringContaining("em/en dash in caption or hook"),
    );
    // The hook is read by the same gate, which is what makes it distinct from
    // the card-level dash warning and the body one.
    writeSlides(post({ hook: "apple sues openai – trade secrets" }));
    expect(verifyDigest(root, DAY).warnings).toContainEqual(
      expect.stringContaining("em/en dash in caption or hook"),
    );
  });

});
