import { describe, expect, it } from "vitest";
import { stripCssComments } from "../src/site/css";
import { NOTIFY_CSS } from "../src/site/notify";
import { REFRESH_CSS } from "../src/site/today";
import { MASTHEAD_CSS, page } from "../src/site/page";

// The sheet is inlined in all 34 built documents, so its comments are paid for
// on every page view: 5,127 bytes of the 13,329, 2,294 gzipped off a day page
// and 2,347 off 404.html, which is 31.7% of that page. They stay in page.ts.
describe("stripCssComments", () => {
  it("removes a comment and the line it owned, keeping the declarations", () => {
    expect(stripCssComments("a{color:red}\n/* why red */\nb{color:blue}\n")).toBe(
      "a{color:red}\nb{color:blue}\n",
    );
  });

  it("removes a comment that spans lines", () => {
    expect(stripCssComments("a{x:1}\n/* one\n   two\n   three */\nb{y:2}\n")).toBe("a{x:1}\nb{y:2}\n");
  });

  it("leaves a comment marker inside a quoted value alone", () => {
    // The sheet's grain and both pen marks are `url("data:image/svg+xml,...")`
    // strings. None holds a marker today; a scanner means a later one may.
    const css = `a{background-image:url("data:image/svg+xml,%3Csvg/*not a comment*/%3E")}`;
    expect(stripCssComments(css)).toBe(css);
    const single = `a{content:'/* kept */'}`;
    expect(stripCssComments(single)).toBe(single);
  });

  it("does not end a string on an escaped quote", () => {
    const css = `a{content:"he said \\" /* still inside */ "}`;
    expect(stripCssComments(css)).toBe(css);
  });

  it("ships an unterminated comment rather than the rest of the sheet", () => {
    // A typo in page.ts should cost a comment, never the palette.
    const css = ":root{--accent:#d4976a}\n/* unclosed\nbody{color:var(--accent)}\n";
    expect(stripCssComments(css)).toBe(css);
  });

  it("keeps the newlines the sheet is read by", () => {
    // site.test.ts matches `@media print{...\n}` on exactly this shape.
    expect(stripCssComments("@media print{\n/* note */\nbody{padding:0}\n}\n")).toBe(
      "@media print{\nbody{padding:0}\n}\n",
    );
  });
});

describe("the page shell", () => {
  const html = page(
    { title: "t", description: "d", path: "x.html", type: "website" },
    "<main>body</main>",
  );
  const sheet = /<style>([^]*?)<\/style>/.exec(html)?.[1] ?? "";

  it("ships no stylesheet comments", () => {
    expect(sheet).not.toContain("/*");
    expect(sheet).not.toContain("*/");
  });

  it("still ships the sheet the comments documented", () => {
    // The guard against a stripper that eats more than it was given: the
    // declarations each removed comment explained are still here.
    expect(sheet).toContain("--accent:#d4976a");
    expect(sheet).toContain('@font-face{font-family:"Karla fallback"');
    expect(sheet).toContain("@media print{");
    // The break of last resort, whose comment is the one the pen marks' used
    // to sit beside; `mark.pen{` stood here until #540 moved the marks out.
    expect(sheet).toContain("overflow-wrap:break-word");
    // The floor tracks the shared chrome, which is what this shell emits, and
    // it moves when a block leaves that chrome for the one page it dresses:
    // the notify family first (#494, 1,705 bytes, 7000 -> 6517), then the
    // hero and day list (#503, 730 bytes, 6517 -> 5787), then the refresh
    // note's rules (#532, 443 bytes, 5787 -> 5343), then the prose, pager and
    // pen rules (#540, 2,274 bytes, 5343 -> 3069), then the masthead's
    // .head/.dot/.tag (#544, 178 bytes, 3069 -> 2891). All five by a move
    // rather than by the stripper, and the claim under it is the same claim:
    // every named declaration below is still checked. The second half of it
    // is below: a page that does pass styles gets them whole.
    expect(sheet.length).toBeGreaterThan(2800);
  });

  it("runs a page's own block through the same stripper", () => {
    // `styles` is inside the one <style> the shell emits, so the comments in
    // notify.ts's sheet stop at the build like the shared chrome's do. The
    // point of interpolation is load-bearing: @media print hides .notify at
    // equal specificity, so a block appended after it would print the bell.
    const withBell = page(
      { title: "t", description: "d", path: "x.html", type: "website", styles: NOTIFY_CSS },
      "<main>body</main>",
    );
    const belled = /<style>([^]*?)<\/style>/.exec(withBell)?.[1] ?? "";
    expect(belled).toContain(".install-help::backdrop{");
    expect(belled).toContain("@keyframes spin{");
    expect(belled).not.toContain("/*");
    expect(belled.indexOf(".notify{")).toBeLessThan(belled.indexOf("@media print{"));
    expect(belled.length).toBeGreaterThan(sheet.length);
    // and the shell asked for nothing carries none of it
    expect(sheet).not.toContain(".notify-btn");
    expect(sheet).not.toContain(".install-help");
    expect(sheet).not.toContain("@keyframes spin{");
    // The masthead's three rules left the chrome the same way (#544): the
    // shell alone builds no header, so it declares none of them, and the two
    // documents that do build one get them through the slot.
    expect(sheet).not.toContain(".head{");
    expect(sheet).not.toContain(".tag{");
    expect(sheet).not.toContain(".dot{");
    const withMasthead = page(
      { title: "t", description: "d", path: "x.html", type: "website", styles: MASTHEAD_CSS },
      "<main>body</main>",
    );
    const mast = /<style>([^]*?)<\/style>/.exec(withMasthead)?.[1] ?? "";
    for (const rule of [".dot{", ".head{", ".tag{"]) expect(mast).toContain(rule);
    expect(mast.indexOf(".head{")).toBeLessThan(mast.indexOf("@media print{"));
    // The index's own two blocks are the same case: build.ts emits .hero and
    // .days on that page alone, so 33 of the 34 documents have no element
    // either family can match and the shell hands them nothing.
    expect(sheet).not.toContain(".hero");
    expect(sheet).not.toContain(".days");
    // And the refresh note's, which #528 left in the chrome when the markup it
    // dresses moved to the newest day: 33 of 34 documents cannot match it.
    expect(sheet).not.toContain(".refresh-note");
    expect(sheet).not.toContain("@keyframes drain");
    // And the day page's, which #540 moved: the prose, the pager and the pen
    // marks dress markup build.ts emits on day pages alone, so index.html and
    // 404.html, the two documents that are not day pages, match none of it.
    expect(sheet.match(/\.prose\{|\.prose (?!code\{background:none)/)).toBeNull();
    expect(sheet.match(/\.pager\{|\.pager [a-z]/)).toBeNull();
    expect(sheet).not.toContain("mark.pen{");
    expect(sheet).not.toContain(".pen-u{");
    expect(sheet).not.toContain(".pen-o{");
    expect(sheet).not.toContain("@media print,(forced-colors:active){");
    // The print block is the exception and stays whole: its display:none row
    // names .pager beside .crumbs, .notify and .today-note, and `.prose code`
    // sits in the same block. Splitting a five-selector rule to spare two
    // pages thirty bytes is the ordering risk #540 declined to take.
    expect(sheet).toContain(".crumbs,.pager,.notify,.today-note{display:none}");
    expect(sheet).toContain(".prose code{background:none}");
  });

  // The note wears `today-note refresh-note`, so the two margins meet at equal
  // specificity and source order is the whole of the tie-break: `.today-note`
  // is in the chrome and `.refresh-note` arrives as `styles`, which is why the
  // slot's position carries this block as well as the bell's. Print is the
  // other end, and it covers the note through `.today-note`.
  it("lands the note's rules after the chrome's note and before print", () => {
    const withNote = page(
      { title: "t", description: "d", path: "x.html", type: "article", styles: REFRESH_CSS },
      "<main><p id=\"refresh-note\" class=\"today-note refresh-note\" hidden></p></main>",
    );
    const noted = /<style>([^]*?)<\/style>/.exec(withNote)?.[1] ?? "";
    expect(noted).toContain(".refresh-note{margin:1.4rem 0 0");
    expect(noted).toContain("@keyframes drain{");
    expect(noted).not.toContain("/*");
    expect(noted.indexOf(".today-note{")).toBeLessThan(noted.indexOf(".refresh-note{"));
    expect(noted.indexOf(".refresh-note{")).toBeLessThan(noted.indexOf("@media print{"));
    expect(
      noted.indexOf("@media (prefers-reduced-motion:reduce){.refresh-note"),
    ).toBeLessThan(noted.indexOf("@media print{"));
    expect(noted).toContain(".crumbs,.pager,.notify,.today-note{display:none}");
  });

  it("leaves the body's own comment markers alone", () => {
    // A digest is free to quote css: `code` spans render into the page, and
    // the stripper is pointed at the sheet rather than the document so they
    // come through. The script block is the same case for the same reason.
    const withCss = page(
      { title: "t", description: "d", path: "x.html", type: "website" },
      "<main><p>the sheet reads <code>/* grain */</code> here</p></main>",
    );
    expect(withCss).toContain("<code>/* grain */</code>");
  });

  it("ships no inline script comments either", () => {
    // Until #477 this read the other way round: the block holds
    // `"//gc.zgo.at/count.js"`, `"https://yasint.dev"` and
    // `!from.startsWith("//")`, so the stripper had to be a parser rather
    // than a regex and the comments stayed. script.ts is that parser, so the
    // claim is now the inverse, plus the three `//` that are not comments.
    const script = /<script>([^]*?)<\/script>/.exec(html)?.[1] ?? "";
    expect(script).not.toMatch(/^[ \t]*\/\//m);
    expect(script).toContain('navigator.serviceWorker.register("/sw.js")');
    expect(script).toContain('!from.startsWith("//")');
    expect(script).toContain('"https://yasint.dev"');
    expect(html).toContain('src="//gc.zgo.at/count.js"');
  });
});
