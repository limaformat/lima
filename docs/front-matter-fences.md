# Front matter fences 1.0

**Status:** Draft · **Version:** 1.0.0

This companion to [Lima 2.1](lima-spec.md) specifies how a caller splits a Markdown file into its front matter and its body. Lima reads the **document**, the text between the front matter delimiters, and leaves removing the delimiters to the caller (Lima §1). This companion is normative for splitting only. The Lima specification does not depend on it, and a Lima reader conforms without it. Its conformance cases are in [`corpus/front-matter/`](../corpus/front-matter/).

The baseline is the default YAML front matter of `micromark-extension-frontmatter` 2.0.0, read by `micromark` 4.0.3. Both read the same fence lines: a first line of three hyphens with trailing spaces or tabs, the first such line after it as the closer, the three line breaks of Lima, and a byte order mark passed over before the opener. §5 lists where this procedure differs from the baseline and what authors gain.

## 1. Input and positions

The **input** is the text of a whole Markdown file as a string of characters. A caller that decodes a file keeps a leading byte order mark as the character U+FEFF, so that §2 step 2 sees it. The procedure reads only fence lines and line breaks. It neither checks nor changes the text it returns: the Lima reader checks the document (Lima §2 step 3).

Lines and positions are those of Lima §1. A **physical line** ends at CRLF, CR, LF or the end of the input. The first three each count as one line break. A **position** is a line and a column, both one-based. The column of a character is one plus the number of Unicode code points before it on its physical line. The end of the input is the position after the last character of the last line.

## 2. Splitting

1. Read physical lines from the original text. CRLF is one line break, a lone CR or LF is one line break, and the end of the input ends the last line.
2. On the first line only, pass over one leading U+FEFF for the opening test. A **fence line** is three ASCII hyphens (U+002D) followed by zero or more spaces or tabs, compared on the whole line without its line break. If the first line is no fence line, the result is `none`.
3. Visit the following lines in order. The first fence line closes the block, also on the line right after the opener. Anything else stays in the enclosed text: an indented `---`, `...`, a fourth hyphen, text after the hyphens.
4. On a closer, the result is `present`. The document is the text between the fence lines, including the last line break before the closing line. The body is the text after the closing line and its line break. Either may be empty. A closing line at the end of the input, with no line break, closes.
5. At the end of the input without a closer, the result is `malformed`, with the finding `frontmatter/unclosed` at the first hyphen of the opener. This includes an input that is only `---`, with or without a line break. Its hint asks for a closing `---`.

Without an opener, the procedure reads the first line only. After an opener, it reads each following line once, up to the closer or, without one, to the end of the input. A tagged opener such as `---lima` is no fence line, so such a file has no front matter by this procedure.

## 3. Result

| Kind | What the result holds | Rule |
| --- | --- | --- |
| `none` | The body: the whole input, including a leading U+FEFF. | §2 step 2 |
| `present` | The document and the body that step 4 gives, and their positions (§4). | §2 step 4 |
| `malformed` | The finding: its identifier `frontmatter/unclosed`, its position (§4) and its hint. There is no document and no body: the caller has nothing to pass to a Lima reader. | §2 step 5 |

The wording of a hint is free, as Lima §10.1 leaves it. A conformance case checks the identifier and the position of a finding.

## 4. Positions

1. The document starts at line 2, column 1. A `present` result names that line as its document start line.
2. The document ends at column 1 of the closing line. The body starts at column 1 of the line after the closing line, or at the end of the input where the closing line has no line break.
3. A position at line *l* and column *c* of the document lies at line *s* + *l* − 1 and column *c* of the input, where *s* is the document start line. The column does not change, since the document holds whole lines.
4. The finding of a `malformed` result lies at line 1, column 1, or at column 2 after a leading U+FEFF.

A binding may add the boundaries as offsets in its own string units, such as UTF-16 code units, code points or UTF-8 bytes. The case `supplementary-character-before-positions` works through the positions of a file with a byte order mark, CRLF line breaks and a supplementary character in its document.

## 5. Differences from the baseline

| Difference from the baseline | What authors gain | What it costs |
| --- | --- | --- |
| An opener commits to a block. Without a closer, also as a lone `---` at the end of the input, the result is `malformed`. micromark declines an unclosed block and needs a line break after the opener, so the file reads as Markdown. | A missing closer gets a finding instead of leaving the file unchecked without a word. | A file that starts with `---` as a Markdown thematic break gets the finding too. `***` writes that break. |
| The result is two slices of the original text and their positions, and the body starts after the line break of the closing line. micromark gives tokens of its preprocessed text, without a leading U+FEFF and with U+0000 replaced by U+FFFD, and leaves the line break of the closing line to the Markdown after it. Its columns count UTF-16 code units and take a tab to the next tab stop. | The Lima reader gets the original text, with the last line break that a folded body (Lima §5.3 step 5) and the byte limit (Lima §7) depend on. A caller gets the exact Markdown body and maps each finding to its place in the file. | A binding keeps the boundaries of the slices and names their units. The cases give the boundaries as lines and code-point columns, and the TypeScript binding adds UTF-16 offsets. |
