# Front matter fences conformance cases

Each JSON file is one case: a Markdown file and how it splits at its front matter fences. The suite checks the companion specification, which says where a caller finds the text that Lima reads, apart from the language and its corpus. Run `bun src/front-matter.ts` from `corpus/runner` to load and check the suite. The TypeScript tests compare `splitFrontMatter` with each case under Bun and Node. [Front matter fences](../../docs/front-matter-fences.md) · [Case schema](../schema/front-matter.schema.json) · [Loader](../runner/src/front-matter.ts)

## Rules

The companion's rules are named as the [Lima 2.1 cases](../lima-2/README.md#rule-and-example-identifiers) name the specification's: a step of a numbered list is `2/step-3/visit-the-following-lines`, and a row of a rule table is `3/kind-2/present`. The loader reads them with the same checker and its own classification of the companion's forms. Every rule is cited by a case, and every citation names a rule.

## Reading a case

- The filename is the case `id` followed by `.json`. A member name repeated within one object is refused. Every case specifies `specVersion` as `1.0`, cites one or more `rules` and may explain itself in `notes`.
- `input` is the whole file as a JSON string. A case file holds printable ASCII and LF only, so the input writes a byte order mark, a CR, a tab and every character beyond ASCII as an escape that shows.
- `expect` gives the result. `kind` is `none`, `present` or `malformed`. A `none` result gives the `body`, which is the whole input. A `present` result gives the `document` and the `body`, and the positions `documentStart`, `documentEnd` and `bodyStart`. A `malformed` result gives its `finding`: the `id` `frontmatter/unclosed`, its `line` and its `column`. No case compares the hint, whose wording is free.
- A position is a one-based `line` and a `column` in Unicode code points, as the companion states it (§4). Each is a JSON string holding its decimal spelling, as in the Lima 2.1 cases, and a position lies on a line of the input, at most one column after its last character. A binding converts a position to the offsets of its own strings. The TypeScript tests compare the UTF-16 offsets of `splitFrontMatter` with the positions, converted by the loader without the splitter's code.
- `parseCore`, on a `present` case, reads its document. It cites the rules of the Lima specification that the reading shows and gives its outcomes as `expect` gives them in a Lima 2.1 case. The loader checks the reading as that case, with the document as its input and `parseCore` as its entry point, so the Lima 2.1 schema and decoder check it. These cases show that the line break before the closing fence reaches the reader.

## Coverage

The cases cover each row of a comparison of front matter recognisers: a byte order mark, the three line breaks, padding, a fourth hyphen and text after the hyphens on either fence, `...`, an indented `---` in a block scalar, blank lines and prose before the opener, adjacent fences, an opener without a closer, a file without front matter and a closer at the end of the input. Further cases give mixed line breaks, a second byte order mark, whitespace beyond ASCII after a fence, a thematic break after adjacent fences, a supplementary character before a position, a lone `---` with and without a line break, an empty input, U+0000 in the document and the body, and U+2028, which is no line break.
