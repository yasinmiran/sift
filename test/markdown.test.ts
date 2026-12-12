import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/site/markdown";

describe("pen marks", () => {
  it("renders scribbled underline and circle marks", () => {
    const html = renderMarkdown("a ==big deal== and ((circled)) here");
    expect(html).toContain('<mark class="pen pen-u">big deal</mark>');
    expect(html).toContain('<mark class="pen pen-o">circled</mark>');
  });

  it("parses inline markdown inside a mark", () => {
    expect(renderMarkdown("==**loud**==")).toContain(
      '<mark class="pen pen-u"><strong>loud</strong></mark>',
    );
  });

  it("leaves equals inside link urls alone", () => {
    const html = renderMarkdown("see [x](https://e.com/a?t=YWJjZA==) now");
    expect(html).toContain('href="https://e.com/a?t=YWJjZA=="');
    expect(html).not.toContain("pen-u");
  });

  it("leaves ordinary parens and stray equals alone", () => {
    const html = renderMarkdown("plain (text (nested)) and a == b");
    expect(html).not.toContain("<mark");
    expect(html).toContain("a == b");
  });
});

// The page's faces (Fraunces for the headings, Karla for the prose) draw
// U+0027 and U+0022 as upright typewriter primes, and the archive carries
// 2,311 of them across 31 of 31 days. The substitution happens on the token
// stream, so what it may and may not reach is the whole of the question.
describe("typographic quotes", () => {
  it("sets apostrophes and quotation pairs in the face's own marks", () => {
    const html = renderMarkdown('It\'s a "big" day for Nvidia\'s board.');
    expect(html).toContain("It’s a “big” day for Nvidia’s board.");
    expect(html).not.toContain("&#39;");
    expect(html).not.toContain("&quot;");
  });

  it("leaves code spans and fenced blocks in the characters the agent wrote", () => {
    const html = renderMarkdown("the `ssh-keygen -t` flag\n\n```\nconst s = \"x\";\n```\n");
    expect(html).toContain("<code>ssh-keygen -t</code>");
    expect(html).toContain('const s = &quot;x&quot;;');
  });

  it("leaves a link's url alone and sets its text", () => {
    const html = renderMarkdown('[the "paper"](https://e.com/a?q=\'x\')');
    expect(html).toContain("href=\"https://e.com/a?q='x'\"");
    expect(html).toContain(">the “paper”</a>");
  });

  it("keeps an elision and a plural possessive as apostrophes", () => {
    const html = renderMarkdown("the '90s called, and its users' apps are exposed");
    expect(html).toContain("the ’90s called, and its users’ apps are exposed");
    expect(html).not.toContain("‘");
  });

  it("opens a quotation at the start of a line but not a possessive after a code span", () => {
    // A text token is a fragment of a line: marked hands the renderer `'s
    // default` as its own token, where index 0 is not a sentence's start.
    const html = renderMarkdown('"code red" is what `ssh-keygen`\'s maintainers called it');
    expect(html).toContain("“code red”");
    expect(html).toContain("</code>’s maintainers");
  });

  it("sets the quotes inside a pen mark too", () => {
    expect(renderMarkdown('==a "marked" phrase==')).toContain(
      '<mark class="pen pen-u">a “marked” phrase</mark>',
    );
  });
});
