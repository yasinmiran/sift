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
  // Sources whose stored bodies read as text with words missing, which is a
  // success everywhere else in this line: they fetch, they parse, they store
  // a full day and they are counted in `created`. See garbledSources.
  garbled: string[];
}

// A source lands in `garbled` at three stored bodies and 60% of them gappy.
// Both numbers come from the archive rather than from taste: simulated over
// all 32 day files (10,172 items, 51 slugs), the rule names vercel-blog on
// 20 of 32 days and no other source on any day. At 50% it is 21 days and at
// 75%-of-4 it is 13, all of them the same single source, so the threshold
// picks how loudly one broken feed reports, not which feeds it catches.
const GARBLED_MIN_BODIES = 3;
const GARBLED_SHARE = 0.6;

export interface TextTally {
  bodies: number;
  gappy: number;
}

/** The slugs whose stored text this run read as lossy, in the order met. */
export function garbledSources(tallies: Map<string, TextTally>): string[] {
  const out: string[] = [];
  for (const [slug, t] of tallies) {
    if (t.bodies >= GARBLED_MIN_BODIES && t.gappy / t.bodies >= GARBLED_SHARE) out.push(slug);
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
    garbled: [],
  };
  // Keyed by slug and counted on the items this run stores: an item the seen
  // index already holds was measured by the run that stored it, and a
  // headline with no body says nothing about the source's text.
  const tallies = new Map<string, TextTally>();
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
        const stored = toStored(item, source.topics);
        file.items.push(stored);
        if (stored.content) {
          const tally = tallies.get(source.slug) ?? { bodies: 0, gappy: 0 };
          tally.bodies++;
          if (hasTextGap(stored.content)) tally.gappy++;
          tallies.set(source.slug, tally);
        }
        markSeen(state, day, key);
        stats.created++;
      }
    } catch (e) {
      stats.failures.push(source.slug);
      warn("source failed", { source: source.slug, error: String(e) });
    }
  }

  stats.garbled = garbledSources(tallies);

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
// then a property a test can hold down.
export function failureAnnotations(stats: IngestStats, env: Record<string, string | undefined>): string[] {
  if (env.GITHUB_ACTIONS !== "true") return [];
  return stats.failures.map((slug) => `::warning title=source failed::${slug} stored nothing this run`);
}

// The sibling of the above, for a source that stores its day and hands on
// text with the words missing from it (#481, #482). It fails nothing: the
// fetch worked, the parse worked, `failures` is empty and `created` counts
// the items, so this line is the only thing in the run that says the text is
// not usable. Same channel, same shape, same reason the env is read here.
export function garbledAnnotations(stats: IngestStats, env: Record<string, string | undefined>): string[] {
  if (env.GITHUB_ACTIONS !== "true") return [];
  return stats.garbled.map(
    (slug) => `::warning title=source text garbled::${slug} stored text with words dropped out of it this run`,
  );
}

const invokedDirectly = process.argv[1]?.endsWith("ingest.ts");
if (invokedDirectly) {
  const stats = await runIngest(resolve("data"));
  console.log(JSON.stringify(stats));
  for (const line of [...failureAnnotations(stats, process.env), ...garbledAnnotations(stats, process.env)]) {
    console.log(line);
  }
}
