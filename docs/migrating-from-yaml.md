# Migrating YAML front matter

Start with `parseCore(text)`. Give it the text between the Markdown fences. It is strict by default
and leaves dollar signs alone. Its comparison point is the YAML 1.2 core schema with the YAML 1.1
timestamp type. That detail matters if your current reader uses YAML 1.1 booleans or leaves every
date as text. For example, `country: NO` is a string in Lima, and `published: 2026-12-07` is an
instant at UTC midnight. As in YAML, `version: 1.10` is the number 1.1: quote a version, as in
`version: "1.10"`, to keep its digits. [Reference YAML](lima-spec.md#11-versions-and-the-yaml-boundary)

## YAML form → what Lima does → how to write it

Lima reports the selected error and its source line. Choose a replacement according to the value your
site expects. Quoting is often enough for text. For a boolean, number or instant, use its Lima
spelling. The hints below also cover common mistakes at the YAML boundary. [Diagnostic and hint tables](lima-spec.md#10-diagnostics)

| YAML form or input | What strict Lima Core does | How to write it |
| --- | --- | --- |
| `True`, `TRUE`, `False`, `FALSE`, `Null`, `NULL` | Reports `UNSUPPORTED_YAML`. | Use `true`, `false`, `null` or `~` for a typed value. Quote the original spelling for text. |
| `09`, `+42`, `1.`, `0o10`, `0xFF` | Reports `UNSUPPORTED_YAML` for YAML numbers outside the decimal grammar. | Write `9`, `42`, `1.0`, `8` or `255`. Quote identifiers such as `"09"`. |
| `.inf`, `-.Inf`, `+.INF`, `.nan`, `.NaN`, `.NAN` | Reports `UNSUPPORTED_YAML`. Numbers must be finite. | Quote the spelling, or supply a finite value your application accepts. |
| An integer outside the safe range, or a decimal that overflows or rounds from nonzero to zero | Reports `INVALID_NUMBER`. | Quote the original digits when precision matters, or supply a representable number. |
| A timestamp with a space or tab, lowercase `t`/`z`, missing seconds or zone, fractional seconds, short fields, whitespace before the zone, or an offset such as `-0700` | Reports `INVALID_DATE`. | Use `2026-12-07T09:00:00-07:00` with a known zone. Quote if the zone is unknown or the fractional precision must survive. |
| Impossible calendar day, clock time or zone offset in an ISO value | Reports `INVALID_DATE`. | Correct the component or quote the text. |
| Folded `>`, `>-`, `>+`, keep `\|+` or an explicit indentation indicator such as `\|2` or `>2-` | Reports `UNSUPPORTED_YAML` at the header. | Use keyed `\|` to clip, `\|-` to strip. Place `^^` at the start of each dedented line you want to join. Use a quoted string with `\n` to keep extra final breaks. |
| Comment after `\|` or `\|-` | Reports `UNSUPPORTED_YAML` at the header. | Move the comment to the line above the key. |
| Bare block scalar in a sequence item (`- \|`, `- \|-`) or a whole literal or folded header in a flow item or member value | Reports `UNSUPPORTED_YAML`. | Quote a one-line string, use a double-quoted string with `\n`, or give the item a mapping key for the multiline text. |
| Quoted text spanning lines, or an indented continuation of a plain scalar | Reports `INVALID_QUOTE` or `INVALID_INDENTATION`. Non-strict mode reads a quoted value of a key or of a sequence item over its lines, folded as in YAML, with a warning (below). | For a wrapped sentence, close the quote on its line. For multiline text use a keyed `\|` or `\|-` and join intended continuations with `^^`. |
| Inline `[…]` or `{…}` spanning lines | Reports `INVALID_FLOW_SYNTAX`. | Close it on the line. For several lines use dash items or indented mapping entries. |
| Text after a matched collection, such as `[WIP] draft` | Reports `INVALID_FLOW_SYNTAX`. | Quote the entire value to keep the trailing text. |
| Trailing comma, empty flow item, missing flow separator, or mismatched closer | Reports `INVALID_FLOW_SYNTAX`. | Remove the extra comma, give each item a value, use `key: value` (or `key: null`) and match the brackets. |
| A sequence directly inside a sequence, or a collection nested in a flow mapping | Rejects the collection shape. The only flow child collection allowed is a mapping in an outer flow sequence. | Use block mappings for nested fields. Give a nested list its own mapping key. |
| `&anchor`, `*alias`, `!tag` or `!!str` on a value | Reports `UNSUPPORTED_YAML`. | Write the value explicitly. Quote a literal leading `&`, `*` or `!`. For reuse, opt in to Lima references. |
| YAML merge key `<<` | Rejects the unquoted key. | Write the resulting members explicitly. Quoting `"<<"` gives an ordinary key. |
| Spaced key, dotted key, or another key containing a character outside `key-char` (§3), or starting with one outside `initial`, such as `/`, `-` or `*` | Rejects the unquoted key, including in an inline mapping or an entry-like sequence item. The hint names the character, as in `Quote a key containing "+"` or `Quote a key starting with "/"`. A slash after the first character is a key character: `Autor/in: x` reads as in YAML, and `${Autor/in}` reaches it (§8). | Quote the whole key to keep it, as in `"R&D": x`. Neither `$(…)` nor `${…}` can reach a quoted key that `name` (§3) does not match, such as `"R&D"` or `"/a"`. For a path like `seo.title`, write `seo:` with `title:` indented below it. Quote the whole item if `- Step one: Preheat` is meant as text. |
| Explicit key (`?` alone or followed by space or tab), including `- ? key` and `[? key]` | Reports `UNSUPPORTED_YAML`. | Choose a string key and write an ordinary mapping entry. Quote the whole item if the question mark belongs to its text. |
| Implicit flow mapping such as `[part: one]` or `[part:]` | Reports `INVALID_FLOW_SYNTAX`. | Use `[{part: one}]` or `[{part: null}]` for a mapping, or quote the whole item for text. |
| Unquoted scalar key such as `01`, `0x1F`, `1e3`, `True`, `NULL`, a float or a date | Reports `UNSUPPORTED_YAML` and asks for quotes. Keys such as `2024`, `true` and `null` keep their spelling as text. A scalar spelling Lima refuses as a value, such as an out-of-range integer, also needs quotes as a key. | Quote the desired key name, including any leading zeroes. |
| Whitespace other than space or tab at an inline or key edge, before a comment hash or after a dash | Reports `UNSUPPORTED_YAML` with the U+ number. Plain text can contain that character internally. | Use ordinary padding. Quote the key or value if the character or hash belongs to it. |
| A less-indented comment or text line following literal content | The first nonempty line sets the indentation. A shorter nonempty line ends the body and follows the enclosing block rules. A comment there is skipped. | Align literal content with the first text line. Use a shorter empty line for a blank line. Keep literal tabs after the body indentation. |
| A tab on a whitespace-only literal body line | Reports `INVALID_INDENTATION` even when the tab follows the body indentation. Non-strict mode warns and keeps the dedented text. | Use spaces on blank lines. On lines with text, a literal tab may follow the body indentation. |
| A leading blank literal line with more spaces than the first text line | Reports `INVALID_INDENTATION`. Non-strict mode warns and keeps surplus spaces in the value. | Leave the line empty or align it with the first text line. |
| Nonempty literal clip body at end of input | Appends a final LF even when the last physical line has no terminator. | Use the strip header if the value should end without LF. |
| A second occurrence of the same key | Reports `DUPLICATE_KEY` on the later line. | Choose one value, or give the values distinct keys. |
| Tab or non-space whitespace before a key, or misaligned siblings | Reports the offending line. Whitespace hints identify the character. | Indent with ordinary spaces and align sibling keys or dashes. A tab immediately after the colon is a valid separator. |
| Fullwidth colon `：` or missing separator | Cannot recognise the entry. | Use ASCII `:` followed by a space or tab, or end a block line with `:`. |
| YAML directives (`%YAML`, `%TAG`), document markers (`---`, `...`) or a multi-document stream | Rejects the directive or marker. | Split the file at its front matter fences with `splitFrontMatter` ([Front matter fences](front-matter-fences.md)) and pass one document mapping per call. |
| A top-level sequence, scalar or flow collection | Expects block mapping entries at the root. | Give the value a field name, such as `tags: [news, local]`. |
| `\0`, a surrogate escape or a pair such as `\uD83D\uDE00` in double quotes | Reports `INVALID_ESCAPE`. | Use `\u0000` for NUL. Write `😀` or a single `\U0001F600` for that character. For other unsupported YAML escapes use the literal character or its Unicode scalar escape. |
| Input, key, string, nesting or entry count beyond a resource limit | Reports `RESOURCE_LIMIT`. | Reduce or split the metadata. [Inclusive bounds](lima-spec.md#7-resource-limits) |

Single quotes already work the YAML way. `'It''s ready'` reads as `It's ready`. A backslash is literal
inside single quotes and plain text. Ordinary `|` and `|-` keep and strip the final break respectively
for a nonempty body. A German or slash date such as `07.12.2026` or `2026/12/07` stays text.

`parse` adds `${key}` and `$(name)` lookup. It also reads `$$` as a literal dollar in active text. Use
`parseCore` for existing shell snippets or templates whose dollar spellings must survive verbatim.
Both readers recognise Lima's `^^` join at the start of a dedented line under `|` or `|-`. To preserve
literal carets there, use a quoted string. Under a folded `>` or `>-`, which non-strict mode reads, the two
carets are text.

## Reading existing front matter before fixing it

`parseCore(text, { strict: false, onWarning })` reads front matter as it stands and reports each thing a
strict reader would refuse. Every recovery warns, so a document that brings no warning is ready for strict
mode. It reads four YAML forms that strict mode refuses, each with a warning that tells you what to write.

| YAML form | Non-strict value | What the warning asks for |
| --- | --- | --- |
| A folded block scalar under a key, `description: >` or `>-` | The text as YAML 1.2.2 folds it: single line breaks become spaces, and breaks beside more indented lines and empty lines stay | A keyed `\|` or `\|-`, with `^^` at the start of each line to join |
| A date-time with a space for `T`, fractional seconds, a space before the zone or an offset without a colon, such as Jekyll's `2024-01-01 10:00:00 +0100` | That instant, in whole seconds | `2024-01-01T10:00:00+01:00` |
| A pair in an inline list, `[part: one]` | The mapping `{part: one}` as that item | `[{part: one}]` |
| A quoted value of a key or of a sequence item whose closing quote stands on a later line | The text as YAML 1.2.2 folds it: a line break between two lines of text becomes a space, each empty line a line break, and a `\` that ends a line in double quotes joins the next line directly | A literal block where the value fits, or one line with `\n` for line breaks in double quotes |

Other unsupported forms can give a different value in non-strict mode or stop the read. A folded body that YAML
rejects, where an empty line before the first line of text has more spaces than that line, is not read: the header
keeps its spelling, `>` or `>-`, as text, and each line of text under it is skipped with its own warning. A date-time without a
zone stays text. So does a pair whose key is outside Lima's key grammar, such as `[two words: 1]`, or whose colon
has no space or tab after it. The pair supplies the mapping, and Lima still reads its key and value: `[a: True]` holds the
text `True` and `[0x10: 1]` the key `0x10`, each with a second warning.

A quoted value is read over several lines only where YAML accepts its lines; an escape plays no part in that, so `\q`
keeps its spelling and warns as on one line. Where YAML does not accept them, for example where a later
line is indented no deeper than the key or the dash of its entry, where the closing quote is followed by anything but
a comment, or where no closing quote comes, the opening line reads on its own as before: the unclosed quote is text,
and each line after it is read for itself. A quote inside `[…]` or `{…}` and a quoted key still end on their line.
The escapes are Lima's, and none decides whether the value is read: one that Lima does not have, such as `\e`, keeps
its spelling and warns. With References, a quoted value interpolates each source reference as text. Use `$$` for a literal dollar.
[YAML boundary](lima-spec.md#11-versions-and-the-yaml-boundary)

## Converting a site

```sh
lima check --diff content
lima check --fix content
```

The first command shows the fixes as a unified diff, the second writes them and reports what remains. Run `--fix`
when you switch to a Lima reader: the folded fix writes `^^`, which a YAML reader reads as text. Skill files are
never edited.

Each fix is read back before it is shown or written and must give the same value, including key order, scalar kinds
and, where the document uses references, the value with references evaluated. Only the edited spans change. A
date-time with a compact offset such as `+0800` becomes `+08:00`: Lima reads both as the same instant, while YAML
reads the first as text and the second as a date.

A multiline mapping value takes a literal block when its lines fit the writer's rules and pass the read-back.
A wrapped sentence goes onto one line, and so does a value that cannot take a block: a sequence item, a value
followed by a comment, a line starting with `^^`, which needs quotes to preserve the carets, or a block the read-back
refuses. On one line a double-quoted value keeps its escape spellings and any escape warnings. A single-quoted value
keeps its quotes unless it needs double quotes to write a line break as `\n`.

What has no fix keeps its warning: a date-time without a zone or with a fraction of a second other than zeros, a
folded body that no literal body reproduces, a pair whose key or value still has a warning of its own, a quoted value
whose lines would join into a reference opener or a complete escape, and other forms in the table above, such as `True`, a number YAML
reads differently, a duplicate key or a quoted value that YAML does not read over its lines. Choose the meaning of each
yourself. `lima check --fail-on-warnings` then shows whether anything remains.
[CLI usage](../cli/README.md#preview-and-apply-fixes)

## Measured front matter

On **2026-12-07**, the strict Core reader at `59ff17d` was compared with js-yaml 5.2.3's `load` using
the §11 schema. The survey was repeated at reader `c41d4bc` after the changes to typed keys, flow syntax,
whitespace and tabs in literal bodies. All counts below were confirmed across the same **33,711** front matter blocks.

| Outcome | Blocks |
| --- | ---: |
| Same value | 29,967 |
| Different value | 0 |
| Lima error at a folded header (`>` or `>-`) | 3,561 |
| Lima error at a Jekyll timestamp with a space | 121 |
| Lima error at a multiline quoted string | 9 |
| Lima error at a key containing `/` or `!` | 9 |
| Lima error at multiline flow or continued plain text | 5 |
| Lima error at a YAML-typed scalar spelling | 17 |
| Both readers rejected the block | 20 |
| Lima accepted an empty document as an empty mapping and the reference rejected it | 2 |

The input came from shallow clones of `github/docs`, `mdn/content`, `kubernetes/website`,
`gohugoio/hugoDocs`, `withastro/docs`, `11ty/11ty-website`, `jekyll/jekyll`, `facebook/docusaurus`
and `vercel/next.js`. The script scans visible `.md`, `.mdx` and `.markdown` files outside
`node_modules` for a first-line `---` followed by at least one content line (which may be blank) and a closing
`---` line. Both fences must end in LF or CRLF. The reader consumes an initial UTF-8 BOM and supplies
the enclosed text with a final newline. The comparison ignores mapping key order, preserves sequence order
and compares instants by epoch milliseconds. Each block counts once. The script groups Lima refusals
by diagnostic, separating folded headers and YAML-typed scalars. The table names the forms found in that run.
The survey predates Lima 2.3, which reads a `/` after the first character of a key. It counted keys containing
`/` or `!` together, so it does not say how many of those blocks Lima 2.3 reads.

Run `bun scripts/measure-front-matter.ts` from the repository root with network access. It removes each temporary clone after reading it and prints aggregate counts and the checked-out revisions. The original survey retained counts only. Save the script’s JSON output with each new measurement to retain the nine revisions alongside their counts. The gate runs the offline
differential test on generated and hand-authored documents. [Measurement script](../scripts/measure-front-matter.ts) · [Differential test](../compat/test/frontmatter.test.ts)
