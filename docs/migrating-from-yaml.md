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
| `True`, `TRUE`, `False`, `FALSE`, `Null`, `NULL` | Reports `UNSUPPORTED_YAML`. Non-strict mode reads YAML's value with a warning (below). | Use `true`, `false`, `null` or `~` for a typed value. Quote the original spelling for text. |
| `09`, `+42`, `1.`, `0o10`, `0xFF` | Reports `UNSUPPORTED_YAML` for YAML numbers outside the decimal grammar. Non-strict mode reads `+42`, `1.` and `0xFF` as numbers, the spellings of `yaml-shared-scalar` (§6), with a warning (below), and keeps `09` and `0o10` as text. | Write `9`, `42`, `1.0`, `8` or `255`. Quote identifiers such as `"09"`. |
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
| Spaced key, dotted key, or another key containing a character outside `key-char` (§3), or starting with one outside `initial`, such as `/` or `-` | Reports `UNSUPPORTED_YAML` for a plain key candidate (§3 step 4), which YAML reads as a plain scalar and which does not start as a number or a date does (§3 step 4.5), as for `long name`, `seo.title`, `R&D` or `/docs/a/`: in a block entry, an inline mapping, an entry-like sequence item or a pair. Non-strict mode reads that key with a warning (below). Any other candidate is rejected as malformed in both modes, and the hint names the character, as in `Quote a key containing "@"` or `Quote a key starting with "*"`: one that starts as a number or a date does (`-1`, `1_0.5`, `2 words`), one that starts with a YAML indicator (`@type`, `*a`), one that holds a tab or a control character, and in an inline collection one that holds `?` or starts with `:`. A slash after the first character is a key character: `Autor/in: x` reads as in YAML, and `${Autor/in}` reaches it (§8). | Quote the whole key to keep it, as in `"R&D": x`. Neither `$(…)` nor `${…}` can reach a quoted key that `name` (§3) does not match, such as `"R&D"` or `"/a"`. For a path like `seo.title`, write `seo:` with `title:` indented below it. Quote the whole item if `- Step one: Preheat` is meant as text. |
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
mode. It reads six YAML forms that strict mode refuses, each with a warning that tells you what to write.

| YAML form | Non-strict value | What the warning asks for |
| --- | --- | --- |
| A folded block scalar under a key, `description: >` or `>-` | The text as YAML 1.2.2 folds it: single line breaks become spaces, and breaks beside more indented lines and empty lines stay | A keyed `\|` or `\|-`, with `^^` at the start of each line to join |
| A date-time with a space for `T`, fractional seconds, a space before the zone or an offset without a colon, such as Jekyll's `2024-01-01 10:00:00 +0100` | That instant, in whole seconds | `2024-01-01T10:00:00+01:00` |
| A pair in an inline list, `[part: one]` | The mapping `{part: one}` as that item | `[{part: one}]` |
| A quoted value of a key or of a sequence item whose closing quote stands on a later line | The text as YAML 1.2.2 folds it: a line break between two lines of text becomes a space, each empty line a line break, and a `\` that ends a line in double quotes joins the next line directly | A literal block where the value fits, or one line with `\n` for line breaks in double quotes |
| A `yaml-shared-scalar` (§6), which YAML 1.1 and the YAML 1.2 core schema read alike and Lima spells otherwise: `True`, `TRUE`, `False`, `FALSE`, `Null`, `NULL`, a number of Lima after a plus sign (`+3`, `+1.5`), a whole number that ends in its point (`1.`, `-1.`) and a hexadecimal integer (`0x10`) | YAML's value: the boolean, the null or the number | Lima's spelling, `true`, `false`, `null`, `3`, `1.5`, `1.0` and `16`, or quotes for text |
| A plain key candidate (§3 step 4), an unquoted key that YAML reads as a plain scalar and that does not start as a number or a date does (§3 step 4.5), such as `long name`, `seo.title`, `/docs/a/` or `-a1`, in a block entry, a sequence item, an inline mapping or a pair | The key with exactly that spelling | Quotes around the key, `"long name"`. For the first key of a sequence item, as in `- Step one: Preheat`: quotes around the key for a mapping, or around the whole item for a string |

Other unsupported forms can give a different value in non-strict mode or stop the read. A folded body that YAML
rejects, where an empty line before the first line of text has more spaces than that line, is not read: the header
keeps its spelling, `>` or `>-`, as text, and each line of text under it is skipped with its own warning. A date-time without a
zone stays text. So does a pair whose key is malformed, such as `[@home: 1]`, or whose colon
has no space or tab after it. The pair supplies the mapping, and Lima still reads its key and value: `[a: True]` holds the
boolean, `[a: 007]` the text `007`, `[two words: 1]` the key `two words` and `[0x10: 1]` the key `0x10`, each with a second warning.

The production names its spellings by their form, so it is narrower than what YAML readers agree on. Every other
spelling of YAML stays text as before. That holds where YAML 1.1 and YAML 1.2 readers part: an octal (`0o17`), a
leading zero before an eight or a nine (`09`), a number that starts with its point after a sign (`+.5`), and an
exponent without its sign after a point (`1.e3`). It also holds for spellings that they read alike and the
production leaves out: a leading zero before octal digits (`007`, which is 7 in octal and in decimal), an exponent
with its sign after a plus sign or after a point without digits (`+1.5e+3`, `1.e+3`), and an infinity or a
not-a-number (`.inf`, `.nan`), which Lima does not have. A number of the production that Lima's range does not
hold, such as `0x20000000000000`, stays text too. A boolean or a number read this way interpolates with the spelling
of its source (`True`, `+3`), as every boolean and number of a document does. A null inserts nothing, however it is
spelled.

A key is read this way only where it passes the test of a plain key candidate (§3 step 4). The test promises one
direction, and no more of it than step 4.5 names: it admits no key that the integer, float and timestamp types of
YAML 1.1, the YAML 1.2 core schema or the YAML readers that front matter tools use read as a number or a date. It
does not promise to admit every key that a YAML reader reads as the string of its spelling. A candidate that starts
as a number or a date does stays malformed: without its underscores and commas, and after any plus and minus signs,
it starts with a digit or a point. `-1`, `1_0.5`, `-0x10`, `1:30.5` and `-01:30` start so, and one reader or another
reads each as a number. `-,5`, `+-5` and `++5` start so too: one of these readers removes underscores and commas
before it matches an integer, and others read a number after two signs. The test looks at nothing after that start,
so `2 words`, `1.2.3`, `.v2` and `_1.5` stay malformed although every reader reads a string. Signs before any other
character can start a key, as in `-a1`, `+version2` and `--x`. The merge key `<<` stays malformed too, and so does a
candidate that holds a tab, a control character or a character that a reader takes for a line break (U+0085, U+2028,
U+2029), a candidate with a tab in the padding around it, a key whose colon stands more than 1024 characters beyond
its start, which is YAML's bound for a key on one line, a key at the start of a line that starts with `---`, which a
reader can take for a document marker whatever follows, and a candidate that YAML itself refuses, such as `@type` or
`%x`. A `name` and a typed key read as before, also where a YAML reader types them: `1_000: x` has the key `1_000`,
and `0x10: x` the key `0x10` with its warning.

The promise is about the key. Around it Lima's own rules hold as for every key, and a YAML reader may read the
document otherwise there. A byte order mark at the start of the document is a character of the first key's spelling,
with a warning, where a YAML reader drops it. Wide whitespace at an edge of a key belongs to the key's spelling, and
the test looks at the candidate without it: a no-break space before `-1: x` leaves the candidate `-1`, and the line
stays malformed. A tab after the colon separates a key from its value in Lima, where some YAML readers refuse the
tab.

The key is text: a `${…}` spelled in it is not a reference. In a
sequence item such as `- Step one: Preheat`, earlier versions kept the whole item as text; Lima 2.4 reads the mapping
`{"Step one": "Preheat"}` that YAML reads, and its warning names both ways to write it.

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
lima check --reader lima --diff content
lima check --reader lima --fix content
```

The first command shows the fixes as a unified diff, and the second writes the same edits and reports what remains
for a Lima reader. Without `--reader lima`, the fixes preserve the reading for YAML. The folded fix may write `^^`
on joined lines for Lima. A YAML reader reads those markers as text. Skills always use YAML and are protected from
edits by default.

Each fix is read back before it is shown or written and must give the same value, including key order, scalar kinds
and, where the document uses references, the value with references evaluated. The Core warnings that no fix ends
must remain as well, each at the place where the edits leave it; a reference is compared by its position in the
decoded string, so the line and column of a References warning can move, as in a value that becomes a block. A fix
edits the text of its own form alone, which the tests of the six fixes hold, not the read-back. A
date-time with a compact offset such as `+0800` becomes `+08:00`: Lima reads both as the same instant, while YAML
reads the first as text and the second as a date.

A multiline mapping value takes a literal block when its lines fit the writer's rules and pass the read-back.
A wrapped sentence goes onto one line, and so does a value that cannot take a block: a sequence item, a value
followed by a comment, a line starting with `^^`, which needs quotes to preserve the carets, or a block the read-back
refuses. So does a value whose block would have more than twice the UTF-8 bytes of the value in its quotes, from the
opening quote to the closing one, without the spaces or tabs that follow it: every line of a block repeats the
indentation of its key. On one line a double-quoted value keeps its escape spellings and any escape warnings. A single-quoted value
keeps its quotes unless it needs double quotes to write a line break as `\n`.

A scalar of YAML takes Lima's spelling of the value that was read, `True` becoming `true`, `+3` becoming `3`, `1.`
becoming `1.0` and `0x10` becoming `16`, and a plain key of a mapping takes quotes. A number keeps its digits, so
that a YAML reader reads the type and the zero it read before: `+0.0000001` becomes `0.0000001` and `-0.` becomes
`-0.0`. A pair takes its braces whatever its key and its value take: `lima check --reader lima --fix` writes `[a b: True]` as
`[{"a b": true}]` in one pass. In an editor a quick fix makes the edit of one diagnostic, and each is checked by
itself. Strict mode reports the first error alone: the pair, whose quick fix is its braces, then the key and then the
value, each with its own. An error without a fix, such as `007`, stays the one that strict mode shows until you have
decided on it, and the six migration quick fixes of what follows come then. Non-strict mode reports all of them at once. `[a: 1.]` becomes `[{a: 1.0}]`, where
`lint/float-spelling` warns as at every `1.0`. `[a: +1.50]` becomes `[{a: +1.50}]` and keeps the findings of its
value, about which you decide.

What has no fix keeps its warning: a date-time without a zone or with a fraction of a second other than zeros, a
folded body that no literal body reproduces, a quoted value whose lines would join into a reference opener or a
complete escape, the first key of a sequence item, where you choose between a mapping and a string, a float such as
`+1.50` whose digits a number does not keep, a boolean or number whose
spelling a reference inserts into text or could insert once a partial `$(name)` is supplied, a key that would be
longer in quotes, with the padding before its colon, than the 1024 characters YAML allows a key on one line, which
the fix counts in UTF-16 code units, and other forms in the table above, such as `007`, a number YAML reads
differently, a duplicate key or a quoted value that YAML does not read over its lines. Choose the meaning of each
yourself. `lima check --reader lima --fail-on-warnings` checks the resulting files with the same reader as the
migration.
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
by diagnostic, separating folded headers, YAML-typed scalars and plain keys. The table names the forms found in that run.
The survey predates Lima 2.3, which reads a `/` after the first character of a key. It counted keys containing
`/` or `!` together, so it does not say how many of those blocks Lima 2.3 reads. It also predates Lima 2.4, whose
strict mode reports such a key as `UNSUPPORTED_YAML` and whose non-strict mode reads it.

Run `bun scripts/measure-front-matter.ts` from the repository root with network access. It removes each temporary clone after reading it and prints aggregate counts and the checked-out revisions. The original survey retained counts only. Save the script’s JSON output with each new measurement to retain the nine revisions alongside their counts. The gate runs the offline
differential test on generated and hand-authored documents. [Measurement script](../scripts/measure-front-matter.ts) · [Differential test](../compat/test/frontmatter.test.ts)
