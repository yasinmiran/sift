import { describe, expect, it } from "vitest";
import { stripScriptComments } from "../src/site/script";

// The javascript is inlined in every built document, so its comments are paid
// for on every page view: 689 bytes off a day page and off 404.html, 2,350 off
// the index, which is 318 / 350 / 1,061 gzipped. They stay in the source.
describe("stripScriptComments", () => {
  it("removes a comment and the line it owned, keeping the statements", () => {
    expect(stripScriptComments('let a = 1;\n// why one\nlet b = 2;\n')).toBe("let a = 1;\nlet b = 2;\n");
  });

  it("removes an indented comment, which is how they sit inside a block", () => {
    expect(stripScriptComments("if (x) {\n  // note\n\tlet y = 1;\n}")).toBe("if (x) {\n\tlet y = 1;\n}");
  });

  it("leaves a // inside a string alone", () => {
    // All three live in the block page.ts emits, and none is a comment.
    const js = 'const u = "https://yasint.dev";\nif (!from.startsWith("//")) go();\nq("//gc.zgo.at/count.js");';
    expect(stripScriptComments(js)).toBe(js);
  });

  it("leaves a // inside a regex literal alone", () => {
    const js = 'const rooted = /^\\/\\//;\nconst day = /(\\d{4})\\.html$/;';
    expect(stripScriptComments(js)).toBe(js);
  });

  it("leaves a trailing comment where it is", () => {
    // Deliberately narrow: only a line that opens with `//` is a comment with
    // no parsing, so the end of a code line is left to the author.
    const js = "let a = 1; // kept";
    expect(stripScriptComments(js)).toBe(js);
  });

  it("returns a script carrying a backtick untouched", () => {
    // A template literal is the one string that spans lines, so a line
    // starting with `//` inside one is text. Guess at nothing: give it back.
    const js = "const s = `line one\n// not a comment\n`;\n// a real one";
    expect(stripScriptComments(js)).toBe(js);
  });

  it("keeps the newlines the block is read by", () => {
    expect(stripScriptComments("\n// lead\na();\n")).toBe("\na();\n");
  });
});
