import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodiedSources,
  bodylessAnnotations,
  bodylessSources,
  failureAnnotations,
  failureReason,
  garbledAnnotations,
  garbledSources,
  runIngest,
  textTallies,
  type IngestStats,
} from "../src/pipeline/ingest";
import { today } from "../src/day";
import { loadDay, type StoredItem } from "../src/pipeline/day-file";
import { loadState, saveState } from "../src/pipeline/state";
import type { SourceConfig } from "../src/pipeline/sources";

// Fabricated feed with fresh pubDates: the ingest window drops anything older
// than 48h, so recorded fixtures (frozen in June) would come back empty here.
const rssFixture = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
  <item><title>First post</title><guid>a1</guid><link>https://example.com/1</link><pubDate>${new Date().toUTCString()}</pubDate><description>alpha body</description></item>
  <item><title>Second post</title><guid>a2</guid><link>https://example.com/2</link><pubDate>${new Date().toUTCString()}</pubDate><description>beta body</description></item>
  <item><title>Third post</title><guid>a3</guid><link>https://example.com/3</link><pubDate>${new Date().toUTCString()}</pubDate><description>gamma body</description></item>
</channel></rss>`;

// The shape #481 found, three bodies quoted from the archive and one clean
// one: every inline label is lifted out of its sentence and dropped after
// the stop, and what is left where the word was is a space in front of the
// punctuation. Three of four is the rule's own edge, not a comfortable
// margin.
const gappyFixture = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
  <item><title>One</title><guid>g1</guid><link>https://example.com/g1</link><pubDate>${new Date().toUTCString()}</pubDate><description>ByteDance’s is now available on .Seedance 2.5 FlashAI Gateway Seedance 2.5 Flash is a faster, lower-cost version of . The output is close to the standard model.</description></item>
  <item><title>Two</title><guid>g2</guid><link>https://example.com/g2</link><pubDate>${new Date().toUTCString()}</pubDate><description>connects your own model endpoints to .Private InferenceAI Gateway Those models now run through the same authentication, , and observability as , so every model is managed in one place.</description></item>
  <item><title>Three</title><guid>g3</guid><link>https://example.com/g3</link><pubDate>${new Date().toUTCString()}</pubDate><description>Today we’re announcing , the open-source framework for building production-ready agents.</description></item>
  <item><title>Four</title><guid>g4</guid><link>https://example.com/g4</link><pubDate>${new Date().toUTCString()}</pubDate><description>Instant deployments now support CSS, images, fonts and other assets alongside HTML and Markdown.</description></item>
  <item><title>Five, a headline and no body</title><guid>g5</guid><link>https://example.com/g5</link><pubDate>${new Date().toUTCString()}</pubDate></item>
  <item><title>Six, a headline and no body</title><guid>g6</guid><link>https://example.com/g6</link><pubDate>${new Date().toUTCString()}</pubDate></item>
</channel></rss>`;

// The same four bodies and two headlines, a slice at a time. A day's items
// reach the file across the two scheduled ingests plus whatever the digest
// agent force-runs, and the guids are stable, so a later run re-offers the
// earlier slice and the seen index turns it away.
const gappyItems = gappyFixture.match(/<item>[\s\S]*?<\/item>/g)!;
const gappyFeed = (n: number): string =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${gappyItems.slice(0, n).join("\n")}</channel></rss>`;

const actions = { GITHUB_ACTIONS: "true" };

const stubFetch = (body: string) => async () => ({ statusCode: 200, body, headers: {} });

const src = (slug = "techmeme", over: Partial<SourceConfig> = {}): SourceConfig => ({
  slug,
  kind: "rss",
  url: "https://feed.example",
  topics: ["startups-industry"],
  enabled: true,
  ...over,
});

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "sift-ingest-"));
});

describe("runIngest", () => {
  it("writes today's items file with day, topics and sorted items", async () => {
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources: [src()] });
    expect(stats.created).toBe(3);
    const file = loadDay(dataDir, today());
    expect(file.day).toBe(today());
    expect(file.generatedAt).not.toBe("");
    expect(file.items).toHaveLength(3);
    for (const i of file.items) {
      expect(i.topics).toEqual(["startups-industry"]);
      expect(i.sourceSlug).toBe("techmeme");
    }
  });

  it("skips an unchanged feed on re-run and dedups seen items on a changed one", async () => {
    const sources = [src()];
    await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    const unchanged = await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    expect(unchanged.created).toBe(0);
    expect(unchanged.skipped).toBe(1);
    expect(unchanged.duplicate).toBe(0); // the feed never parsed, so nothing was deduped
    // Same guids, different body: feed hash changes, seen index must dedup.
    // `created: 0` alone cannot say that happened -- an adapter that returned
    // nothing passes it identically -- so the dedup is asserted on the count
    // of items the seen index turned away.
    const touched = rssFixture.replace("alpha body", "alpha body edited");
    const reparsed = await runIngest(dataDir, { fetchImpl: stubFetch(touched) as never, sources });
    expect(reparsed.created).toBe(0);
    expect(reparsed.duplicate).toBe(3);
    expect(loadDay(dataDir, today()).items).toHaveLength(3);
  });

  it("merges only new items into an existing day file", async () => {
    const sources = [src()];
    await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    const grown = rssFixture.replace(
      "</channel>",
      `<item><title>Fourth post</title><guid>a4</guid><link>https://example.com/4</link><pubDate>${new Date().toUTCString()}</pubDate><description>delta body</description></item></channel>`,
    );
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(grown) as never, sources });
    expect(stats.created).toBe(1);
    expect(loadDay(dataDir, today()).items).toHaveLength(4);
  });

  it("drops promotional items and flags paywalled ones", async () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Great tool (Sponsor)</title><guid>s1</guid><pubDate>${new Date().toUTCString()}</pubDate><description>buy it</description></item>
      <item><title>Big scoop</title><guid>s2</guid><link>https://www.wsj.com/tech/big-scoop</link><pubDate>${new Date().toUTCString()}</pubDate><description>news</description></item>
      <item><title>Normal post</title><guid>s3</guid><link>https://example.com/p</link><pubDate>${new Date().toUTCString()}</pubDate><description>fine</description></item>
    </channel></rss>`;
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(xml) as never, sources: [src("newsletter")] });
    expect(stats.created).toBe(2);
    expect(stats.dropped).toBe(1);
    const items = loadDay(dataDir, today()).items;
    expect(items.map((i) => [i.externalId, i.paywalled]).sort()).toEqual([
      ["s2", true],
      ["s3", false],
    ]);
  });

  it("isolates a failing source and lists it in failures", async () => {
    const fetchImpl = async (url: string) =>
      url.includes("bad")
        ? { statusCode: 500, body: "", headers: {} }
        : { statusCode: 200, body: rssFixture, headers: {} };
    const stats = await runIngest(dataDir, {
      fetchImpl: fetchImpl as never,
      sources: [src("good"), src("bad", { url: "https://bad.example" })],
    });
    expect(stats.created).toBe(3);
    expect(stats.failures).toEqual(["bad"]);
    // The slug says a source stored nothing; this says whether it ever will.
    expect(stats.failureReasons).toEqual({ bad: "fetch https://bad.example failed: 500" });
  });

  it("drops items older than the 48h window from a pull-mode adapter", async () => {
    const now = Date.now();
    const freshTime = Math.floor((now - 40 * 60 * 60 * 1000) / 1000);
    const staleTime = Math.floor((now - 49 * 60 * 60 * 1000) / 1000);
    const hnFetchJson = async (url: string) => {
      if (url.includes("tags=front_page"))
        return {
          hits: [
            { objectID: "1", title: "Fresh story", points: 200, created_at_i: freshTime },
            { objectID: "2", title: "Stale story", points: 200, created_at_i: staleTime },
          ],
        };
      if (url.includes("search_by_date")) return { hits: [] };
      throw new Error("unexpected url " + url);
    };
    const hnSource: SourceConfig = { slug: "hacker-news", kind: "hn", topics: ["ai-llms"], enabled: true };
    const stats = await runIngest(dataDir, { fetchers: { fetchJson: hnFetchJson as never }, sources: [hnSource] });
    expect(stats.created).toBe(1);
    expect(stats.stale).toBe(1);
    const items = loadDay(dataDir, today()).items;
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe("Fresh story");
  });

  // The stats line is the run's whole summary, so it has to account for every
  // item the adapters handed over: a pull-mode source whose items are all
  // already seen must read as a healthy source, not as a silent one. Asserted
  // as the identity rather than on one field, so a future counter that
  // double-counts or skips a branch breaks it.
  it("accounts for every kept item exactly once across created, stale, dropped and duplicate", async () => {
    const now = Date.now();
    const fresh = Math.floor((now - 2 * 60 * 60 * 1000) / 1000);
    const stale = Math.floor((now - 49 * 60 * 60 * 1000) / 1000);
    const hnFetchJson = async (url: string) => {
      if (url.includes("tags=front_page"))
        return {
          hits: [
            { objectID: "1", title: "Real story", points: 200, created_at_i: fresh },
            { objectID: "2", title: "Great tool (Sponsor)", points: 200, created_at_i: fresh },
            { objectID: "3", title: "Yesterday's story", points: 200, created_at_i: stale },
          ],
        };
      if (url.includes("search_by_date")) return { hits: [] };
      throw new Error("unexpected url " + url);
    };
    const kept = 3;
    const hnSource: SourceConfig = { slug: "hacker-news", kind: "hn", topics: ["ai-llms"], enabled: true };
    const deps = { fetchers: { fetchJson: hnFetchJson as never }, sources: [hnSource] };

    const first = await runIngest(dataDir, deps);
    expect(first).toMatchObject({ created: 1, stale: 1, dropped: 1, duplicate: 0 });
    expect(first.created + first.stale + first.dropped + first.duplicate).toBe(kept);

    // Same front page an hour later: the story stored last run is the one the
    // seen index turns away, and it is the only number that moves.
    const second = await runIngest(dataDir, deps);
    expect(second).toMatchObject({ created: 0, stale: 1, dropped: 1, duplicate: 1 });
    expect(second.created + second.stale + second.dropped + second.duplicate).toBe(kept);
    expect(loadDay(dataDir, today()).items).toHaveLength(1);
  });

  it("stays quiet on a no-op run: day file and state bytes are unchanged", async () => {
    const sources = [src()];
    await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    const dayPath = join(dataDir, "items", `${today()}.json`);
    const statePath = join(dataDir, "state.json");
    const dayBytesBefore = readFileSync(dayPath, "utf8");
    const stateBytesBefore = readFileSync(statePath, "utf8");
    await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    expect(readFileSync(dayPath, "utf8")).toBe(dayBytesBefore);
    expect(readFileSync(statePath, "utf8")).toBe(stateBytesBefore);
  });

  it("creates an empty day file on a first run that yields zero items", async () => {
    const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>`;
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(emptyXml) as never, sources: [src()] });
    expect(stats.created).toBe(0);
    const file = loadDay(dataDir, today());
    expect(file.items).toEqual([]);
    expect(file.generatedAt).not.toBe("");
  });

  it("sanitizes a non-http(s) item url to null", async () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Bad link</title><guid>x1</guid><link>javascript:alert(1)</link><pubDate>${new Date().toUTCString()}</pubDate><description>body</description></item>
    </channel></rss>`;
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(xml) as never, sources: [src("newsletter")] });
    expect(stats.created).toBe(1);
    expect(loadDay(dataDir, today()).items[0]!.url).toBeNull();
  });

  it("strips a syndicator's tracking tags from the stored url, not from the item's identity", async () => {
    const link = "https://example.com/story?unlocked_article_code=1._lA&amp;smid=url-share&amp;utm_source=tldrnewsletter";
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Tagged link</title><guid>${link}</guid><link>${link}</link><pubDate>${new Date().toUTCString()}</pubDate><description>body</description></item>
    </channel></rss>`;
    const sources = [src("tldr")];
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(xml) as never, sources });
    expect(stats.created).toBe(1);
    const item = loadDay(dataDir, today()).items[0]!;
    expect(item.url).toBe("https://example.com/story?unlocked_article_code=1._lA");
    // The seen key is sourceSlug:externalId, and externalId is the url the
    // feed gave: a re-run must still recognize the item, not re-ingest it.
    expect(item.externalId).toContain("utm_source=tldrnewsletter");
    const rerun = await runIngest(dataDir, {
      fetchImpl: stubFetch(xml.replace("body", "body edited")) as never,
      sources,
    });
    expect(rerun.created).toBe(0);
  });

  it("only fetches enabled sources and prunes stale seen entries", async () => {
    const state = { sources: {}, seen: { "2020-01-01": ["ghost:1"] } };
    saveState(dataDir, state);
    const stats = await runIngest(dataDir, {
      fetchImpl: stubFetch(rssFixture) as never,
      sources: [src("on"), src("off", { enabled: false })],
    });
    expect(stats.sources).toBe(1);
    expect(loadState(dataDir).seen).not.toHaveProperty("2020-01-01");
  });

  it("annotates the failing source it just isolated", async () => {
    const fetchImpl = async (url: string) =>
      url.includes("bad")
        ? { statusCode: 500, body: "", headers: {} }
        : { statusCode: 200, body: rssFixture, headers: {} };
    const stats = await runIngest(dataDir, {
      fetchImpl: fetchImpl as never,
      sources: [src("good"), src("bad", { url: "https://bad.example" })],
    });
    expect(failureAnnotations(stats, actions)).toEqual([
      "::warning title=source failed::bad stored nothing this run: fetch https://bad.example failed: 500",
    ]);
  });

  it("names a source whose stored bodies read as text with words missing", async () => {
    const stats = await runIngest(dataDir, {
      fetchImpl: stubFetch(gappyFixture) as never,
      sources: [src("vercel-blog")],
    });
    expect(stats.created).toBe(6);
    expect(stats.failures).toEqual([]);
    // Three of the four bodies, not three of the six items: a headline with
    // no body says nothing about the text, and a feed that ships enough of
    // them would otherwise dilute a source out of the count. hacker-news
    // stores 1,011 of 1,116 that way.
    expect(stats.garbled).toEqual(["vercel-blog"]);
  });

  it("counts each source on its own text, not the run's", async () => {
    const stats = await runIngest(dataDir, {
      fetchImpl: (async (url: string) =>
        url.includes("gappy")
          ? { statusCode: 200, body: gappyFixture, headers: {} }
          : { statusCode: 200, body: rssFixture, headers: {} }) as never,
      sources: [src("techmeme"), src("vercel-blog", { url: "https://gappy.example" })],
    });
    expect(stats.created).toBe(9);
    expect(stats.garbled).toEqual(["vercel-blog"]);
  });

  it("leaves a healthy source out of garbled, however many items it stores", async () => {
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources: [src()] });
    expect(stats.created).toBe(3);
    expect(stats.garbled).toEqual([]);
  });

  it("reads the day file it is writing into, so the dedup filter cannot retire the finding", async () => {
    const sources = [src("vercel-blog")];
    await runIngest(dataDir, { fetchImpl: stubFetch(gappyFixture) as never, sources });
    // Same guids, different bytes: the feed re-parses and the seen index
    // turns every item away, so this run stores no body of its own. The text
    // it is accusing is still sitting in today's file.
    const touched = gappyFixture.replace("Instant deployments", "Instant deploys");
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(touched) as never, sources });
    expect(stats.created).toBe(0);
    expect(stats.duplicate).toBe(6);
    expect(stats.garbled).toEqual(["vercel-blog"]);
  });

  it("names a source whose day crosses the floor one run at a time", async () => {
    const sources = [src("vercel-blog")];
    // Two gappy bodies, which is the floor minus one: nothing to say yet.
    const first = await runIngest(dataDir, { fetchImpl: stubFetch(gappyFeed(2)) as never, sources });
    expect(first.created).toBe(2);
    expect(first.garbled).toEqual([]);
    // The third arrives in the next run, which stores exactly one body of its
    // own and would never reach three counting only those. #512: nine of the
    // ten runs before this read `garbled: []` on days whose files named
    // vercel-blog, 12-23's at 5 of 6 across four runs.
    const second = await runIngest(dataDir, { fetchImpl: stubFetch(gappyFeed(3)) as never, sources });
    expect(second.created).toBe(1);
    expect(second.duplicate).toBe(2);
    expect(second.garbled).toEqual(["vercel-blog"]);
  });

  it("keeps a healthy source clean however the day splits", async () => {
    const sources = [src()];
    await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    const stats = await runIngest(dataDir, { fetchImpl: stubFetch(rssFixture) as never, sources });
    expect(loadDay(dataDir, today()).items).toHaveLength(3);
    expect(stats.garbled).toEqual([]);
  });

  it("drops validators for a slug the registry dropped, keeping a disabled one", async () => {
    const validators = { etag: 'W/"stale"', lastModified: null, feedHash: "h" };
    saveState(dataDir, { sources: { gone: { ...validators }, off: { ...validators } }, seen: {} });
    await runIngest(dataDir, {
      fetchImpl: stubFetch(rssFixture) as never,
      sources: [src("on"), src("off", { enabled: false })],
    });
    const sources = loadState(dataDir).sources;
    expect(sources).not.toHaveProperty("gone");
    expect(sources.off).toEqual(validators);
    expect(sources.on!.feedHash).toBeTruthy();
  });
});

// The three shapes the 95-run archive behind #524 actually threw, plus the
// two it has not thrown yet and the command language says it will.
describe("failureReason", () => {
  const SAX = new Error("Unexpected close tag\nLine: 92\nColumn: 7\nChar: >");

  it("flattens a reason that arrives over four lines", () => {
    expect(failureReason(SAX)).toBe("Unexpected close tag Line: 92 Column: 7 Char: >");
  });

  it("leaves no newline for the workflow command to end on", () => {
    // The property, not the string: a ::warning stops at its first CR or LF
    // and spills the rest into the log as loose text.
    expect(failureReason(SAX)).not.toMatch(/[\r\n]/);
    expect(failureReason(new Error("a\r\nb\u2028c\td"))).toBe("a b c d");
  });

  it("drops the Error: prefix the thrown object prints", () => {
    expect(failureReason(new Error("fetch https://news.crunchbase.com/feed/ failed: 403"))).toBe(
      "fetch https://news.crunchbase.com/feed/ failed: 403",
    );
  });

  it("percent-escapes, because actions decodes %XX inside command data", () => {
    expect(failureReason(new Error("fetch https://ex.test/a%20b failed: 500"))).toBe(
      "fetch https://ex.test/a%25" + "20b failed: 500",
    );
  });

  it("caps a reason nothing else bounds", () => {
    const long = failureReason(new Error("x".repeat(400)));
    expect(long).toHaveLength(160);
    expect(long.endsWith("…")).toBe(true);
  });

  it("keeps a reason that lands exactly on the cap", () => {
    // Both sides of the boundary return 160 characters, so only the content
    // tells them apart: the reason that fits keeps its last character rather
    // than trading it for an ellipsis it did not need.
    expect(failureReason(new Error("x".repeat(160)))).toBe("x".repeat(160));
  });

  it("reads a throw that is not an Error", () => {
    expect(failureReason("boom")).toBe("boom");
    expect(failureReason(undefined)).toBe("undefined");
  });
});

// A run stays green when a source dies, so the annotation is the whole of
// what shows without downloading a job log: one line per slug, named, its
// reason beside it, and nothing at all on a clean run.
describe("failureAnnotations", () => {
  const stats = (failures: string[], failureReasons: Record<string, string> = {}): IngestStats => ({
    sources: 54,
    created: 109,
    skipped: 28,
    dropped: 2,
    stale: 21,
    duplicate: 58,
    failures,
    failureReasons,
    garbled: [],
    bodyless: [],
  });

  it("writes one warning command per failed source, in the order they failed", () => {
    expect(failureAnnotations(stats(["alphasignal", "css-tricks"]), actions)).toEqual([
      "::warning title=source failed::alphasignal stored nothing this run",
      "::warning title=source failed::css-tricks stored nothing this run",
    ]);
  });

  // The whole point: a permanent refusal and a host hiccup used to read the
  // same sentence, and on the archive's 14 failure events they were 403,
  // 503 and a parse error that will never come good on its own.
  it("names the reason, so a dead feed and a 503 stop reading alike", () => {
    const reasons = {
      "crunchbase-news": "fetch https://news.crunchbase.com/feed/ failed: 403",
      "css-tricks": "Unexpected close tag Line: 92 Column: 7 Char: >",
    };
    expect(failureAnnotations(stats(["crunchbase-news", "css-tricks"], reasons), actions)).toEqual([
      "::warning title=source failed::crunchbase-news stored nothing this run: fetch https://news.crunchbase.com/feed/ failed: 403",
      "::warning title=source failed::css-tricks stored nothing this run: Unexpected close tag Line: 92 Column: 7 Char: >",
    ]);
  });

  it("keeps the bare sentence when a slug has no reason beside it", () => {
    expect(failureAnnotations(stats(["alphasignal"], { "css-tricks": "nope" }), actions)).toEqual([
      "::warning title=source failed::alphasignal stored nothing this run",
    ]);
  });

  it("says nothing when every source answered", () => {
    expect(failureAnnotations(stats([]), actions)).toEqual([]);
  });

  it("stays quiet outside actions, where the line would be stdout noise", () => {
    expect(failureAnnotations(stats(["alphasignal"]), {})).toEqual([]);
    expect(failureAnnotations(stats(["alphasignal"]), { GITHUB_ACTIONS: "false" })).toEqual([]);
  });
});

// The unit the threshold was calibrated on, and since #512 the unit it is
// evaluated on: a whole day file, keyed by each item's own slug.
describe("textTallies", () => {
  const item = (sourceSlug: string, content: string) => ({ sourceSlug, content }) as never;

  it("counts bodies and gappy bodies per slug", () => {
    const tallies = textTallies([
      item("vercel-blog", "connects your own model endpoints to ."),
      item("vercel-blog", "Today we are announcing , the framework."),
      item("vercel-blog", "Instant deployments now support CSS and fonts."),
      item("techmeme", "A whole sentence with nothing missing from it."),
    ]);
    expect(tallies.get("vercel-blog")).toEqual({ bodies: 3, gappy: 2 });
    expect(tallies.get("techmeme")).toEqual({ bodies: 1, gappy: 0 });
  });

  it("leaves a headline with no body out, which says nothing about the text", () => {
    const tallies = textTallies([item("hacker-news", ""), item("hacker-news", "a clean body")]);
    expect(tallies.get("hacker-news")).toEqual({ bodies: 1, gappy: 0 });
  });

  it("holds no entry for a slug whose every item is bodiless", () => {
    expect([...textTallies([item("hacker-news", ""), item("hacker-news", "")]).keys()]).toEqual([]);
  });

  it("reads the slug off the item, so a day file the registry has moved past still tallies", () => {
    const tallies = textTallies([item("renamed-away", "a body with a word missing before the .")]);
    expect(tallies.get("renamed-away")).toEqual({ bodies: 1, gappy: 1 });
  });
});

// The threshold is the archive's, not taste's: over 32 day files it names
// vercel-blog on 21 days and nobody else on any day. Held down at both
// edges, because a rule nothing fails is a rule nobody wrote down.
describe("garbledSources", () => {
  const tally = (bodies: number, gappy: number) => ({ bodies, gappy });

  it("names a source at three bodies and 60% of them gappy, both edges included", () => {
    expect(garbledSources(new Map([["vercel-blog", tally(3, 2)]]))).toEqual(["vercel-blog"]);
    // Exactly the rule, on both numbers at once: three bodies, 0.6 of five.
    expect(garbledSources(new Map([["vercel-blog", tally(5, 3)]]))).toEqual(["vercel-blog"]);
    expect(garbledSources(new Map([["vercel-blog", tally(15, 12)]]))).toEqual(["vercel-blog"]);
  });

  it("stays quiet under either half of the rule", () => {
    expect(garbledSources(new Map([["two-of-two", tally(2, 2)]]))).toEqual([]);
    expect(garbledSources(new Map([["half", tally(10, 5)]]))).toEqual([]);
    expect(garbledSources(new Map([["clean", tally(40, 0)]]))).toEqual([]);
  });

  it("keeps every named source, in the order the run met them", () => {
    expect(
      garbledSources(
        new Map([
          ["second", tally(4, 4)],
          ["healthy", tally(9, 1)],
          ["first", tally(3, 3)],
        ]),
      ),
    ).toEqual(["second", "first"]);
  });
});

// A garbled source fails nothing: it fetches, parses and stores its day, so
// `failures` is empty and the exit code is 0. This line is the whole of what
// says the text is unusable without a sweep somebody thought to run.
describe("garbledAnnotations", () => {
  const stats = (garbled: string[]): IngestStats => ({
    sources: 54,
    created: 109,
    skipped: 28,
    dropped: 2,
    stale: 21,
    duplicate: 58,
    failures: [],
    failureReasons: {},
    garbled,
    bodyless: [],
  });

  it("writes one warning command per garbled source", () => {
    expect(garbledAnnotations(stats(["vercel-blog", "other"]), actions)).toEqual([
      "::warning title=source text garbled::vercel-blog stored text with words dropped out of it today",
      "::warning title=source text garbled::other stored text with words dropped out of it today",
    ]);
  });

  it("says nothing when every source stored readable text", () => {
    expect(garbledAnnotations(stats([]), actions)).toEqual([]);
  });

  it("stays quiet outside actions, where the line would be stdout noise", () => {
    expect(garbledAnnotations(stats(["vercel-blog"]), {})).toEqual([]);
    expect(garbledAnnotations(stats(["vercel-blog"]), { GITHUB_ACTIONS: "false" })).toEqual([]);
  });
});

// The registry decides who owes a body, so the carve-outs are read off a
// source's own fields rather than kept as a list that a new feed would have
// to be added to by hand.
describe("bodiedSources", () => {
  it("takes the rss feeds that ship text and leaves the rest", () => {
    const registry = [
      src("huggingface-blog"),
      src("hacker-news", { kind: "hn" }),
      src("hf-daily-papers", { kind: "web" }),
      src("arxiv-ai", { kind: "arxiv" }),
      src("fireship", { mediaType: "video" }),
    ];
    expect([...bodiedSources(registry)]).toEqual(["huggingface-blog"]);
  });

  it("counts a disabled rss source, since the day file may still hold its items", () => {
    expect([...bodiedSources([src("quiet", { enabled: false })])]).toEqual(["quiet"]);
  });
});

// The failure garbledSources is blind to by construction: no body, nothing to
// read, nothing counted. The day file is the unit here for the same reason it
// is there (#512), a day arriving across four or five runs a slice at a time.
describe("bodylessSources", () => {
  const item = (sourceSlug: string, content: string): StoredItem =>
    ({ sourceSlug, content }) as StoredItem;
  const all = new Set(["feed", "other"]);

  it("names a source at three items and 60% of them bodyless, both edges included", () => {
    expect(bodylessSources([item("feed", ""), item("feed", ""), item("feed", "x")], all)).toEqual(["feed"]);
    // Exactly the rule on both numbers at once: three items, 0.6 of five.
    const five = [item("feed", ""), item("feed", ""), item("feed", ""), item("feed", "x"), item("feed", "y")];
    expect(bodylessSources(five, all)).toEqual(["feed"]);
  });

  it("stays quiet under either half of the rule", () => {
    expect(bodylessSources([item("feed", ""), item("feed", "")], all)).toEqual([]);
    expect(bodylessSources([item("feed", ""), item("feed", "x"), item("feed", "y")], all)).toEqual([]);
    expect(bodylessSources([item("feed", "a"), item("feed", "b"), item("feed", "c")], all)).toEqual([]);
  });

  it("ignores a source the registry never expected a body from", () => {
    const items = [item("other", ""), item("other", ""), item("other", "")];
    expect(bodylessSources(items, new Set(["feed"]))).toEqual([]);
    expect(bodylessSources(items, all)).toEqual(["other"]);
  });

  it("keeps every named source, in the order the day file met them", () => {
    const items = [
      item("second", ""),
      item("healthy", "a"),
      item("first", ""),
      item("second", ""),
      item("healthy", "b"),
      item("first", ""),
      item("second", ""),
      item("healthy", "c"),
      item("first", ""),
    ];
    expect(bodylessSources(items, new Set(["first", "second", "healthy"]))).toEqual(["second", "first"]);
  });
});

// A title-only source fails nothing either: it fetches, parses and stores its
// headlines, `failures` is empty, `created` counts them, and `garbled` cannot
// speak because there is no text to find words missing from.
describe("bodylessAnnotations", () => {
  const stats = (bodyless: string[]): IngestStats => ({
    sources: 54,
    created: 109,
    skipped: 28,
    dropped: 2,
    stale: 21,
    duplicate: 58,
    failures: [],
    failureReasons: {},
    garbled: [],
    bodyless,
  });

  it("writes one warning command per title-only source", () => {
    expect(bodylessAnnotations(stats(["huggingface-blog", "deepmind-blog"]), actions)).toEqual([
      "::warning title=source text missing::huggingface-blog stored headlines with no body text today",
      "::warning title=source text missing::deepmind-blog stored headlines with no body text today",
    ]);
  });

  it("says nothing when every source shipped its text", () => {
    expect(bodylessAnnotations(stats([]), actions)).toEqual([]);
  });

  it("stays quiet outside actions, where the line would be stdout noise", () => {
    expect(bodylessAnnotations(stats(["huggingface-blog"]), {})).toEqual([]);
    expect(bodylessAnnotations(stats(["huggingface-blog"]), { GITHUB_ACTIONS: "false" })).toEqual([]);
  });
});
