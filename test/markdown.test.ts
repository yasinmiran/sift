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

// A day page is one document with eight named sections and ten phone screens
// of prose, and its Hacker News and Threads sections point back up at entries
// a reader otherwise has to scroll-hunt for. The id is the only thing that
// makes a section addressable, so what the slug is made of, and that two
// headings can never claim one id, is the whole of the question.
describe("section ids", () => {
  it("slugs a heading from its visible text", () => {
    expect(renderMarkdown("## Security & Privacy\n")).toContain('<h2 id="security-privacy">');
    expect(renderMarkdown("## AI / LLMs\n")).toContain('<h2 id="ai-llms">');
  });

  it("reads through a pen mark and a link, and never off a link's url", () => {
    expect(renderMarkdown("## A ==big== day\n")).toContain('<h2 id="a-big-day">');
    const html = renderMarkdown("## See [the post](https://e.com/x)\n");
    expect(html).toContain('<h2 id="see-the-post">');
    expect(html).not.toContain('id="see-the-post-https');
  });

  it("gives a repeated section name a second id rather than a duplicate", () => {
    const html = renderMarkdown("## Research\n\na\n\n## Research\n\nb\n");
    expect(html).toContain('<h2 id="research">');
    expect(html).toContain('<h2 id="research-2">');
  });

  it("steps around the ids the day page's own chrome holds", () => {
    expect(renderMarkdown("## Views\n")).toContain('<h2 id="views-2">');
    expect(renderMarkdown("## Refresh note\n")).toContain('<h2 id="refresh-note-2">');
  });

  it("starts each document with a fresh slug set, so a day is not numbered by its neighbour", () => {
    renderMarkdown("## Research\n");
    expect(renderMarkdown("## Research\n")).toContain('<h2 id="research">');
  });

  it("folds accents and never emits an empty id", () => {
    expect(renderMarkdown("## Café Résumé\n")).toContain('<h2 id="cafe-resume">');
    expect(renderMarkdown("## ***\n")).toContain('<h2 id="section">');
  });

  it("keeps the heading's own depth and rendered markup", () => {
    expect(renderMarkdown("### Deeper\n")).toContain('<h3 id="deeper">Deeper</h3>');
    expect(renderMarkdown("## Security & Privacy\n")).toContain(">Security &amp; Privacy</h2>");
  });
});
