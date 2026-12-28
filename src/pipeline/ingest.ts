// The pipeline's write path, one pass per run:
//
//   sources.json -> fetch (conditional GET where the adapter allows it)
//   -> adapter parse -> 48h publishedAt window -> promo filter -> 7-day
//   dedup -> append to data/items/{day}.json + mark seen in state.json
//
// Idempotent by design: the Action runs it twice a day and anyone can run
// it again; unchanged feeds are skipped, seen items never duplicate, and
// files are only rewritten when their content actually changed (so the
// Action's commit step stays a no-op on quiet runs).
import { resolve } from "node:path";
import { today } from "../day";
import { warn } from "../log";
import { adapterFor, type Fetchers } from "./adapters/registry";
import { hasTextGap, safeHttpUrl, stripTracking } from "./adapters/clean";
import type { RawItem } from "./adapters/types";
import { loadDay, saveDay, type StoredItem } from "./day-file";
import { fetchIfChanged, type FetchImpl } from "./fetch";
import { isPaywalled } from "./paywall";
import { isPromotional } from "./promo";
import { loadSources, type SourceConfig } from "./sources";
import {
  isSeen,
  itemKey,
  loadState,
  markSeen,
  pruneSeen,
  pruneSources,
  saveState,
  type IngestState,
  type SourceState,
} from "./state";

// 48h, not 24: blogs that stamp posts midnight UTC often surface them in
// the feed a day later (Stripe, Anthropic), which a 24h window never sees.
// The seen index keeps the wider window from double-ingesting.
const WINDOW_MS = 48 * 60 * 60 * 1000;

// The run's whole summary, one json line on stdout. Every item an adapter
// returns ends in exactly one of stale, dropped, duplicate or created, so
// those four sum to the `kept` counts the adapters log per source: the line
// closes its own arithmetic rather than leaving the remainder to be inferred.
// `duplicate` is the one that needed naming and the largest in practice (200
// of the 228 items the 2026-10-18 07:58 run handled): without it a source that
// succeeds and re-offers what it offered this morning is indistinguishable
// from one that is being refused, since both store nothing.
export interface IngestStats {
  sources: number;
  created: number;
  skipped: number;
  dropped: number;
  stale: number;
  duplicate: number;
  failures: string[];
  // Why each failed source failed, keyed by its slug. `failures` names three
  // kinds of event with one word: a permanent refusal (crunchbase-news, 403
  // on four runs), a host hiccup (fireship, 503 on three) and a feed the
  // parser cannot read at all (css-tricks, the same "Unexpected close tag"
  // on seven). The reason separating them was thrown, logged once to stderr
  // and then dropped from the summary line, which is the one place the
  // journal's own rule says to read a run's conclusion from. See
  // failureReason.
  failureReasons: Record<string, string>;
  // Sources whose text in TODAY'S FILE reads as words missing, which is a
  // success everywhere else in this line: they fetch, they parse, they store
  // a full day and they are counted in `created`. The one count here that is
  // not about this run's work, because the defect is not either. See
  // garbledSources and textTallies.
  garbled: string[];
  // Sources whose items in TODAY'S FILE arrived as headlines with no body at
  // all, the failure the line above cannot see: textTallies counts bodies, so
  // a feed whose words are going is reported and a feed whose words are gone
  // is not. See bodylessSources and bodiedSources.
  bodyless: string[];
}

// A source lands in `garbled` at three stored bodies and 60% of them gappy.
// Both numbers come from the archive rather than from taste: measured over
// all 32 day files (10,251 items, 51 slugs), the rule names vercel-blog on
// 21 of 32 days and no other source on any day. At 50% it is 21 days and at
// 75%-of-4 it is 14, all of them the same single source, so the threshold
// picks how loudly one broken feed reports, not which feeds it catches.
// The day file is also the unit production counts on (#512): these numbers
// were read off day files, so a run that evaluated its own appends instead
// was answering a question nobody calibrated. Nine of the ten runs before
// that fix read `garbled: []` while four of those days' files named
// vercel-blog, 12-23's at 5 of 6 bodies across four runs that each saw two.
const GARBLED_MIN_BODIES = 3;
const GARBLED_SHARE = 0.6;

export interface TextTally {
  bodies: number;
  gappy: number;
}

// Over the day file the run is writing into, not the run's own appends. The
// dedup check stands between the two: a day arrives across the scheduled
// ingests plus whatever the digest agent force-runs, so every run stores a
// slice and a slice of a broken feed is usually one or two bodies, under any
// floor worth having. The old comment here claimed the rest had been
// "measured by the run that stored it"; no run had. A headline with no body
// still says nothing about the source's text, so it is still not counted.
export function textTallies(items: StoredItem[]): Map<string, TextTally> {
  const tallies = new Map<string, TextTally>();
  for (const item of items) {
    if (!item.content) continue;
    const tally = tallies.get(item.sourceSlug) ?? { bodies: 0, gappy: 0 };
    tally.bodies++;
    if (hasTextGap(item.content)) tally.gappy++;
    tallies.set(item.sourceSlug, tally);
  }
  return tallies;
}

/** The slugs whose text in a day file reads as lossy, in the order met. */
export function garbledSources(tallies: Map<string, TextTally>): string[] {
  const out: string[] = [];
  for (const [slug, t] of tallies) {
    if (t.bodies >= GARBLED_MIN_BODIES && t.gappy / t.bodies >= GARBLED_SHARE) out.push(slug);
  }
  return out;
}

// The same floor and the same share as garbled, and for the same reason: the
// numbers pick how loudly one quiet feed reports, not which feeds are caught.
// Over the 32 archived day files (9,789 items) this names huggingface-blog on
// 8 days and deepmind-blog on 1, and nothing else on any day; garbled names
// one source on 21. The two cannot disagree about an item, since one counts
// only bodies and the other only their absence, and over the archive they
// never name the same source on the same day. `!content` is the test rather
// than a trim, because 0 of the 9,789 archived bodies are whitespace-only.
const BODYLESS_MIN_ITEMS = 3;
const BODYLESS_SHARE = 0.6;

// An empty body is a defect only where the feed was supposed to ship one.
// Two of the archive's five bodyless-heavy sources are bodyless by design and
// the registry already says which: hacker-news is `kind: "hn"`, where the item
// IS a link (990 of its 1,130 carry no body), and fireship is the one
// `mediaType: "video"`, a youtube feed that keeps its description in
// media:group (12 of 12). So the set is read off the registry rather than
// written out as slugs, and a source added later joins it by what it is.
export function bodiedSources(registry: SourceConfig[]): Set<string> {
  return new Set(registry.filter((s) => s.kind === "rss" && !s.mediaType).map((s) => s.slug));
}

/** The slugs that stored headlines and no text in a day file, in the order met. */
export function bodylessSources(items: StoredItem[], expected: Set<string>): string[] {
  const tally = new Map<string, { items: number; empty: number }>();
  for (const item of items) {
    if (!expected.has(item.sourceSlug)) continue;
    const t = tally.get(item.sourceSlug) ?? { items: 0, empty: 0 };
    t.items++;
    if (!item.content) t.empty++;
    tally.set(item.sourceSlug, t);
  }
  const out: string[] = [];
  for (const [slug, t] of tally) {
    if (t.items >= BODYLESS_MIN_ITEMS && t.empty / t.items >= BODYLESS_SHARE) out.push(slug);
  }
  return out;
}

export async function runIngest(
  dataDir: string,
  deps: { fetchImpl?: FetchImpl; fetchers?: Fetchers; sources?: SourceConfig[] } = {},
): Promise<IngestStats> {
  const stats: IngestStats = {
    sources: 0,
    created: 0,
    skipped: 0,
    dropped: 0,
    stale: 0,
    duplicate: 0,
    failures: [],
    failureReasons: {},
    garbled: [],
    bodyless: [],
  };
  const since = new Date(Date.now() - WINDOW_MS);
  const day = today();
  const state = loadState(dataDir);
  const stateSnapshot = JSON.stringify(state);
  const file = loadDay(dataDir, day);
  const fileExisted = file.generatedAt !== "";
  const itemsBefore = file.items.length;

  const registry = deps.sources ?? loadSources();
  for (const source of registry.filter((s) => s.enabled)) {
    stats.sources++;
    try {
      const adapter = adapterFor(source, deps.fetchers ?? {});
      let items: RawItem[];
      if (adapter.mode === "pull") {
        items = await adapter.fetch(since);
      } else {
        const prev = sourceState(state, source.slug);
        const outcome = await fetchIfChanged(source.url!, prev, deps.fetchImpl);
        if (!outcome.changed) {
          Object.assign(prev, outcome.state);
          stats.skipped++;
          continue;
        }
        items = await adapter.parse(outcome.body!, since);
        Object.assign(prev, outcome.state);
      }
      for (const item of items) {
        if (item.publishedAt.getTime() < since.getTime()) {
          stats.stale++;
          continue;
        }
        if (isPromotional(item)) {
          stats.dropped++;
          continue;
        }
        const key = itemKey(item);
        if (isSeen(state, key)) {
          stats.duplicate++;
          continue;
        }
        file.items.push(toStored(item, source.topics));
        markSeen(state, day, key);
        stats.created++;
      }
    } catch (e) {
      stats.failures.push(source.slug);
      stats.failureReasons[source.slug] = failureReason(e);
      warn("source failed", { source: source.slug, error: String(e) });
    }
  }

  stats.garbled = garbledSources(textTallies(file.items));
  stats.bodyless = bodylessSources(file.items, bodiedSources(registry));

  if (!fileExisted || file.items.length > itemsBefore) {
    file.generatedAt = new Date().toISOString();
    saveDay(dataDir, file);
  }
  pruneSeen(state, day);
  pruneSources(state, registry.map((s) => s.slug));
  if (JSON.stringify(state) !== stateSnapshot) saveState(dataDir, state);
  return stats;
}

function sourceState(state: IngestState, slug: string): SourceState {
  return (state.sources[slug] ??= {
    etag: null,
    lastModified: null,
    feedHash: null,
  });
}

function toStored(raw: RawItem, topics: string[]): StoredItem {
  const url = safeHttpUrl(raw.url);
  return {
    sourceSlug: raw.sourceSlug,
    externalId: raw.externalId,
    title: raw.title,
    // externalId keeps the url the feed gave; only the stored link is tidied,
    // so the seen index reads the same across the change.
    url: url && stripTracking(url),
    author: raw.author ?? null,
    publishedAt: raw.publishedAt.toISOString(),
    content: raw.content,
    topics,
    paywalled: raw.paywalled ?? isPaywalled(raw),
    mediaType: raw.mediaType ?? "text",
    ...(raw.points !== undefined && { points: raw.points }),
    ...(raw.comments !== undefined && { comments: raw.comments }),
  };
}

// A thrown feed error is third-party text on its way into a one-line json
// event and a one-line workflow command, so three things happen to it, each
// with its own day in the 95-run archive behind #524.
//
// Flattened, because a reason arrives with its newlines: sax reports a
// malformed document as "Error: Unexpected close tag\nLine: 92\nColumn:
// 7\nChar: >", four lines of one fact, and 7 of the 14 failure events on
// record are that shape. An unflattened reason ends the ::warning command at
// its first newline and spills the rest into the log as loose text.
//
// Percent-escaped, because Actions decodes %XX inside command data. None of
// the 14 carries a %, but every reason this repo has seen is built from a
// url, and a url with a %20 in it is one source away. The flatten runs first
// and leaves no CR or LF for the command to swallow, so the escape has the
// one character left to it rather than a second mechanism for newlines.
//
// Capped, because nothing bounds what an adapter can throw. Longest on
// record is 101 characters (fireship's youtube url plus "failed: 503"), so
// 160 is a bound on a pathological throw rather than a formatter: it fires
// on none of the 14.
const MAX_REASON = 160;

/** A thrown source failure as one line of log-safe, command-safe text. */
export function failureReason(e: unknown): string {
  const flat = String(e)
    .replace(/^Error:\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/%/g, "%25")
    .trim();
  return flat.length > MAX_REASON ? `${flat.slice(0, MAX_REASON - 1)}…` : flat;
}

// A failed source is a caught exception, a `warn` line and a slug in
// `failures`, and none of the three touches the exit code: `alphasignal` died
// on 2026-11-19 and the next sixteen ingest runs all read `success`, with
// `annotations_count` 0 on every one, so the only record was the summary line
// at the bottom of a downloaded job log. A workflow warning annotation is the
// one channel that shows on the run page and in the check-runs api without
// claiming the run failed: the exit code, the summary line and the `warn`
// events stay exactly as they were. Outside Actions the same line is not an
// annotation, just noise in a stdout this repo keeps to one json event per
// line, so the env is read here rather than at the call site: the gate is
// then a property a test can hold down. Since #524 it carries the reason
// too, so the three kinds of event `failures` names with one word stay
// apart on the run page.
export function failureAnnotations(stats: IngestStats, env: Record<string, string | undefined>): string[] {
  if (env.GITHUB_ACTIONS !== "true") return [];
  return stats.failures.map((slug) => {
    // An empty reason reads as a colon with nothing after it, which is worse
    // than the sentence this line has always been.
    const why = stats.failureReasons?.[slug];
    return `::warning title=source failed::${slug} stored nothing this run${why ? `: ${why}` : ""}`;
  });
}

// The sibling of the above, for a source that stores its day and hands on
// text with the words missing from it (#481, #482). It fails nothing: the
// fetch worked, the parse worked, `failures` is empty and `created` counts
// the items, so this line is the only thing in the run that says the text is
// not usable. Same channel, same shape, same reason the env is read here.
// "today" rather than "this run", because the tally is the day file's (#512):
// once a day crosses the floor its later runs repeat the annotation, which is
// the right trade for a channel that was reporting nothing at all.
export function garbledAnnotations(stats: IngestStats, env: Record<string, string | undefined>): string[] {
  if (env.GITHUB_ACTIONS !== "true") return [];
  return stats.garbled.map(
    (slug) => `::warning title=source text garbled::${slug} stored text with words dropped out of it today`,
  );
}

// The third in that family, for a feed that has stopped shipping text at all.
// It fails nothing either: the fetch worked, the parse worked, `created`
// counts the headlines, and `garbled` is silent because there is no body left
// to read. "today" for the same reason as above: the tally is the day file's,
// so a day past the floor repeats the line on its later runs.
export function bodylessAnnotations(stats: IngestStats, env: Record<string, string | undefined>): string[] {
  if (env.GITHUB_ACTIONS !== "true") return [];
  return stats.bodyless.map(
    (slug) => `::warning title=source text missing::${slug} stored headlines with no body text today`,
  );
}

const invokedDirectly = process.argv[1]?.endsWith("ingest.ts");
if (invokedDirectly) {
  const stats = await runIngest(resolve("data"));
  console.log(JSON.stringify(stats));
  for (const line of [
    ...failureAnnotations(stats, process.env),
    ...garbledAnnotations(stats, process.env),
    ...bodylessAnnotations(stats, process.env),
  ]) {
    console.log(line);
  }
}
