import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The ingest workflow is the one job that commits generated files straight to
// main, and three of its lines have to agree for that to be safe: runs are
// serialized by a concurrency group, the checkout takes the branch tip rather
// than the sha the event pinned, and the commit step rebases onto origin/main
// before pushing. Drop the ref and a run the group held behind another starts
// from a base that run already pushed past, so its whole-file rewrite of
// data/items/{day}.json meets the newer one as a rebase conflict and the run
// dies with its items uncommitted (run 52845585936, 12-30).

const ingest = readFileSync(join(__dirname, "../.github/workflows/ingest.yml"), "utf8");

// The yaml block of one step, read as the lines from its "- " to the next.
function step(workflow: string, uses: string): string {
  const steps = workflow.split(/^ {6}- /m).slice(1);
  const found = steps.filter((s) => s.includes(`uses: ${uses}`));
  expect(found).toHaveLength(1);
  return found.join("");
}

describe("ingest workflow", () => {
  it("checks out the branch tip, not the sha the event pinned", () => {
    expect(step(ingest, "actions/checkout@v5")).toMatch(/^\s*ref: main$/m);
  });

  // Pinned to the literal group: an expression here (group: ingest-${{...}})
  // reads as a guard and gives every run a group of its own, which is no guard.
  it("serializes runs under one constant group, so the tip a run checks out is the final one", () => {
    expect(ingest).toMatch(/^concurrency:\n {2}group: ingest$/m);
  });

  it("rebases onto the remote before pushing", () => {
    const commit = ingest.slice(ingest.indexOf("name: commit new data"));
    expect(commit).toContain("git pull --rebase origin main");
    expect(commit.indexOf("git pull --rebase")).toBeLessThan(commit.indexOf("git push"));
  });
});
