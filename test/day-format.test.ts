import { afterEach, describe, expect, it } from "vitest";
import { formatDay } from "../src/site/day-format";

// src/site/day-format.ts is the one place a day key becomes words a reader
// sees: a day page's `.meta` line, both pager links' visible text and their
// aria-labels, every index row, the hero, and each carousel cover's date line
// and alt text. A mutation sweep on 2026-12-24 found its whole coverage to be
// nine string-literal witnesses on three calendar days, all in July, none of
// them importing this function, and `date.getUTCDay()` -> `date.getDay()`
// killed 0 of 390 (see #508). That mutation is what the first case below is
// written to kill; the rest pin the month mapping, the unpadded day and the
// shape, which the sweep's other rows found held only by those same nine.

const tz = process.env.TZ;
afterEach(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

// The weekday is read off a UTC-midnight Date, so it must not depend on where
// the build runs. Read locally instead it is the day before for every negative
// offset, which prints a weekday contradicting the date in the same string:
// `Wed, Dec 24` on the page named 2026-12-24, in the pager that links it and
// on the index row where #462 put the key beside the word so the word could be
// checked. The pages workflow runs in UTC and GitHub Actions cannot be moved,
// so nothing published is wrong; a build run anywhere in the Americas is, and
// the suite stays green either way.
describe("formatDay across the build machine's zone", () => {
  it("names the same weekday west and east of UTC", () => {
    for (const zone of [
      "UTC",
      "Europe/Oslo",
      "America/New_York",
      "America/Los_Angeles",
      "Pacific/Honolulu",
      "Asia/Tokyo",
      "Pacific/Kiritimati",
    ]) {
      process.env.TZ = zone;
      expect(formatDay("2026-12-24"), zone).toBe("Thu, Dec 24");
      expect(formatDay("2026-07-11"), zone).toBe("Sat, Jul 11");
    }
  });
});

describe("formatDay", () => {
  // The month is indexed off the key's own field rather than the Date, so it
  // and the weekday can disagree: MONTH[m] shifts the name a month forward
  // while the weekday stays right, and MONTH[m - 1] with Date.UTC(y, m, d)
  // does the reverse. Each expectation below was read from date(1) in UTC, not
  // from this function.
  it("maps the month name off the key, January and December included", () => {
    expect(formatDay("2026-01-01")).toBe("Thu, Jan 1");
    expect(formatDay("2026-12-31")).toBe("Thu, Dec 31");
    expect(formatDay("2026-09-09")).toBe("Wed, Sep 9");
  });

  // The key is zero-padded and the label is not: the index row reads
  // `2026-07-08 &middot; Wed, Jul 8`, the padded form on the left in `.mono`
  // and the human one on the right. Only two assertions in the suite could see
  // this, both in the pager, and only because its fixture days are
  // single-digit.
  it("leaves the day of month unpadded, where the key beside it is padded", () => {
    expect(formatDay("2026-07-08")).toBe("Wed, Jul 8");
    expect(formatDay("2026-07-08")).not.toContain("Jul 08");
    expect(formatDay("2026-07-18")).toBe("Sat, Jul 18");
  });

  // Month end, year end and a leap day: the three places a weekday walk done
  // by hand goes wrong, and 2028-02-29 is the one date no `+1` can reach.
  it("holds across a month end, a year end and a leap day", () => {
    expect(formatDay("2026-02-28")).toBe("Sat, Feb 28");
    expect(formatDay("2026-03-01")).toBe("Sun, Mar 1");
    expect(formatDay("2028-02-29")).toBe("Tue, Feb 29");
    expect(formatDay("2027-01-01")).toBe("Fri, Jan 1");
  });

  // One shape assertion, because the string is interpolated into an
  // aria-label, a cover's alt text and an rss title: three abbreviated
  // letters, a comma, the month, the day, and nothing else.
  it("formats as `Www, Mmm D`", () => {
    expect(formatDay("2026-12-24")).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/);
  });
});
