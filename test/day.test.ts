import { afterEach, describe, expect, it, vi } from "vitest";
import { daysBefore, today } from "../src/day";

// src/day.ts answers "which day is this", and every file this repo writes is
// named by that answer: data/items/{day}.json, digests/{day}.md,
// data/slides/{day}.json, the dedup and prune horizons, the site's pages. Its
// six consumers each test what they do with a day; nothing tested what a day
// is, and a mutation sweep on 2026-12-22 found three ways to break it that
// the rest of the suite cannot see: the default zone, the zero-padding and
// the APP_TZ override (see #498). This file is that gap, and the three
// mutations are what each case below is written to kill.

const appTz = process.env.APP_TZ;
afterEach(() => {
  vi.useRealTimers();
  if (appTz === undefined) delete process.env.APP_TZ;
  else process.env.APP_TZ = appTz;
});

describe("today", () => {
  // The zone is the day boundary, and Oslo crosses midnight before UTC does:
  // an hour on every winter evening and two on every summer one belong to the
  // next day here and to this one in UTC. The pipeline's late-evening ingest
  // runs land inside exactly that window, so a default pinned anywhere else
  // files their items, and the digest they feed, under the wrong day.
  it("reads the calendar day in Oslo, in both DST phases", () => {
    vi.useFakeTimers();

    // CET, UTC+1: the boundary sits at 23:00Z.
    vi.setSystemTime(new Date("2026-12-21T22:30:00Z"));
    expect(today()).toBe("2026-12-21");
    vi.setSystemTime(new Date("2026-12-21T23:30:00Z"));
    expect(today()).toBe("2026-12-22");

    // CEST, UTC+2: an hour earlier, which a fixed offset cannot do.
    vi.setSystemTime(new Date("2026-07-05T21:30:00Z"));
    expect(today()).toBe("2026-07-05");
    vi.setSystemTime(new Date("2026-07-05T22:30:00Z"));
    expect(today()).toBe("2026-07-06");
  });

  // The day is a filename before it is a date. Six filters in src/ match it as
  // /\d{4}-\d{2}-\d{2}/ (site/build.ts, pipeline/cleanup.ts, digest/verify.ts,
  // digest/recap.ts, slides/build.ts, slides/render.ts), so an unpadded month
  // or day is not a wrong label, it is a file the site never renders, the
  // cleanup never prunes and the verifier never reads. Every clock and fixture
  // in this suite sits in a double-digit month, where padding is invisible:
  // this case is in January on purpose.
  it("zero-pads the month and the day, so the key matches the filters that read it", () => {
    vi.useFakeTimers();

    vi.setSystemTime(new Date("2027-01-05T12:00:00Z"));
    expect(today()).toBe("2027-01-05");
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    vi.setSystemTime(new Date("2027-09-09T12:00:00Z"));
    expect(today()).toBe("2027-09-09");
  });

  // APP_TZ is the documented override and nothing exercised it, so a day
  // function that ignored it entirely passed. It is read per call rather than
  // captured at import, which is what lets one process ask twice.
  it("honours APP_TZ, read on every call", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T23:30:00Z"));

    process.env.APP_TZ = "UTC";
    expect(today()).toBe("2026-12-21");

    process.env.APP_TZ = "Pacific/Kiritimati";
    expect(today()).toBe("2026-12-22");

    delete process.env.APP_TZ;
    expect(today()).toBe("2026-12-22");
  });
});

describe("daysBefore", () => {
  // Pure UTC date math, which is the point: Oslo's 23-hour and 25-hour days
  // must not shorten or lengthen a step, and the horizons that ride on it
  // (state.ts dedup at 7 days, cleanup.ts prune at 30) have to land on the
  // calendar day a human would name.
  it("steps whole calendar days across month, year and DST boundaries", () => {
    expect(daysBefore("2026-12-22", 0)).toBe("2026-12-22");
    expect(daysBefore("2026-12-22", 7)).toBe("2026-12-15");
    expect(daysBefore("2027-01-01", 1)).toBe("2026-12-31");
    expect(daysBefore("2026-03-01", 1)).toBe("2026-02-28");
    expect(daysBefore("2028-03-01", 1)).toBe("2028-02-29");
    expect(daysBefore("2026-01-15", 30)).toBe("2025-12-16");

    // Oslo gains an hour on 2026-03-29 and loses one on 2026-10-25; the day
    // before each is still the day before.
    expect(daysBefore("2026-03-30", 1)).toBe("2026-03-29");
    expect(daysBefore("2026-03-29", 1)).toBe("2026-03-28");
    expect(daysBefore("2026-10-26", 1)).toBe("2026-10-25");
    expect(daysBefore("2026-10-25", 1)).toBe("2026-10-24");
  });

  // The zone belongs to today(), not here: a step of n days is the same n
  // days wherever the process runs, which is what makes the horizons stable.
  it("is independent of APP_TZ", () => {
    process.env.APP_TZ = "Pacific/Kiritimati";
    expect(daysBefore("2026-12-22", 1)).toBe("2026-12-21");
    process.env.APP_TZ = "America/Los_Angeles";
    expect(daysBefore("2026-12-22", 1)).toBe("2026-12-21");
  });
});
