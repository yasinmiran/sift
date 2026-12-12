// Which mark a face sets for a quote is a rendering decision, so it is made
// at render time and the archive keeps the ascii it was written in: digests/
// and data/slides are byte-identical to what the agent committed, the
// substitution is one character for one, and every budget verify.ts measures
// is the length it was. Cormorant (the cards) and Fraunces and Karla (the
// pages) all draw U+0027 and U+0022 as typewriter primes, upright ticks
// where the face draws a comma.
//
// Opening after a space or an opening bracket, closing everywhere else. A
// single quote also has to be followed by a letter to open, which leaves an
// elision ('90s) and a plural possessive (users') as the apostrophes they
// are. A double quote opens at the start of the string as well; a single one
// does not, because a string here can be a fragment of a line rather than a
// whole one (marked hands the renderer `'s ...` as its own text token after
// a code span). Measured over the archive's token stream, that is 54
// token-initial doubles all opening a quotation against one token-initial
// single, which is `ssh-keygen`'s possessive, and no slide display string
// starts with a quote at all.
export const curlyQuotes = (text: string): string =>
  text.replace(/["']/g, (mark, at: number, whole: string) => {
    const gap = /[\s([{]/.test(whole[at - 1] ?? "");
    if (mark === '"') return gap || at === 0 ? "“" : "”";
    return gap && /[A-Za-z]/.test(whole[at + 1] ?? "") ? "‘" : "’";
  });
