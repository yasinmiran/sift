// The chrome stylesheet is inlined in every document (no shared /style.css,
// so there is nothing for a second page view to reuse), and 38.5% of it is
// comments addressed to whoever edits page.ts next: the measurements behind
// the font fallback metrics, the pen-mark wrapping, the print palette. They
// are worth keeping in the source and worth 2,260 gzipped bytes a page to
// nobody reading the site. The source keeps them; this takes them out of the
// transfer.
//
// Quote-aware rather than a regex, because the sheet's two pen marks and the
// paper grain are `url("data:image/svg+xml,...")` strings: today none of them
// holds a comment marker, and a scanner means a later one may.
export function stripCssComments(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const c = css[i]!;
    // A string swallows everything up to its own closing quote, escapes
    // included, so a `/*` inside a data url stays a `/*`.
    if (c === '"' || c === "'") {
      const close = (() => {
        for (let j = i + 1; j < css.length; j++) {
          if (css[j] === "\\") {
            j++;
            continue;
          }
          if (css[j] === c) return j;
        }
        return -1;
      })();
      if (close === -1) break;
      out += css.slice(i, close + 1);
      i = close + 1;
      continue;
    }
    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      // An unterminated comment is a typo in page.ts, and the two ways to
      // read it are "drop the rest of the sheet" and "ship the comment". The
      // second one keeps the palette on the page, so take it.
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += c;
    i += 1;
  }
  out += css.slice(i);
  // Every comment in the sheet owns its lines outright, so stripping one
  // leaves the blank line it sat on. The sheet declares nothing on a blank
  // line, so collapsing them touches only what was removed.
  return out.replace(/[ \t]+$/gm, "").replace(/\n{2,}/g, "\n");
}
