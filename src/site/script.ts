// Every document inlines its javascript the way it inlines the sheet, so the
// comments in it are paid for on every page view: 689 bytes on a day page and
// on 404.html, 2,350 on the index, which is 318 / 350 / 1,061 gzipped (2.7% /
// 7.0% / 8.9% of those pages). css.ts took the sheet's comments out of the
// transfer and stopped at the `<style>` tag, because the script block holds
// `"//gc.zgo.at/count.js"`, `"https://yasint.dev"` and `!from.startsWith("//")`
// and none of those is a comment, so a regex over `//` eats the page.
//
// This is the narrow parser instead. A `//` opens a comment only where it is
// the first thing on its line, which is where every comment in these scripts
// sits and is somewhere no literal can reach: quoted strings and regex
// literals cannot span a newline, so in javascript without template literals a
// line beginning `//` is a comment and nothing else. Template literals do span
// lines, so a script carrying a backtick comes back untouched rather than
// guessed at. A trailing comment after code is left alone for the same reason
// the unterminated css comment is: the cost of being wrong is the page.
export function stripScriptComments(js: string): string {
  if (js.includes("`")) return js;
  return js
    .split("\n")
    .filter((line) => !/^[ \t]*\/\//.test(line))
    .join("\n");
}
