# Lima for VS Code

Syntax highlighting, live diagnostics, and reference navigation for
[Lima](https://limaformat.dev) — the small, specified frontmatter format.

## What it does

### Highlighting

- **`.lima` files** — a full TextMate grammar: keys, comments, block (`-`)
  and flow (`[ ]`, `{ }`) collections, `|` and `|-` literal block scalars and `^^`
  continuation lines, scalar types (string, number, boolean, null, date in
  ISO date or zoned timestamp form), and single/double-quoted
  strings with their real escape rules.
- **References** — `${document.path}` and `$(partial.path)` are
  highlighted in plain, quoted and block values. Quoted references interpolate as text. `$$` represents a literal dollar.
- **Markdown / MDX frontmatter** — the `---` … `---` block at the top of a
  `.md` or `.mdx` file is highlighted as Lima.
- **Semantic highlighting** — keys and comments are also marked where the
  real parser finds them (its `outline()`), as standard `property` and
  `comment` tokens, which a theme with semantic highlighting colours over
  the grammar. The grammar stays the colouring underneath: where it colours
  text as a comment that the parser reads as content, such as a `#` line
  inside a `|` scalar, a token cannot take that colour away.

### Diagnostics

The real Lima parser runs as you type — over `.lima` files and the
frontmatter block of Markdown / MDX — and reports the specification's own
diagnostics: duplicate keys, invalid dates, unknown escape sequences,
unterminated strings, bad flow syntax, resource-limit violations, and the
rest, each with its diagnostic code. Front matter that opens with `---` and
never closes is reported as `frontmatter/unclosed` at its opening fence.

`lima.diagnostics.reader` selects `yaml` (the default) or `lima` for Markdown and MDX front matter.
Standalone `.lima` files always use Lima. Files named `SKILL.md`, regardless of case, always use YAML.
The extension reads front matter under the YAML setting with non-strict Lima, as `lima check` does, with the same hints
and compatibility warnings `lint/yaml-refused-plain`, `lint/caret-join` and `lint/typed-key`. Up to Lima's document
byte limit, it also reports `yaml/syntax` for errors from Eemeli Aro's YAML 1.2 parser and for aliases without an
earlier anchor of the same name. A line can have both a Lima warning and a `yaml/syntax` error. Diagnostics and
reference navigation use the same reader and strictness.

The `lint/float-spelling` warning matches `lima check`. For example,
`version: 1.10` reads as the number 1.1. The preferred quick fix **Quote the
value** replaces `1.10` with `"1.10"` to keep its spelling as a string.

The warning uses the non-strict Core inspection in both editor modes. A
recoverable condition can be an editor error in strict mode while floats in
the inspected value still receive warnings. If Core cannot read the document
even in non-strict mode, it returns no value and there are no float warnings,
as with `lima check`.

The six quick fixes below make the edits of `lima check --reader <reader> --fix` for the file's reader.
Select `lima` to enable folded-block fixes that insert `^^` and date fixes that add a colon to a compact offset.
With `yaml`, a folded block can still become a literal block when it needs no joins, and a date fix can still
normalize a date-time with a colon offset or `Z`.

- **Use a literal block scalar** writes a folded body or a multiline quoted mapping value as `|` or `|-`.
  The folded-body fix uses `^^` on joined lines.
- **Write the value on one line** joins a wrapped sentence, a sequence item, a value followed by a comment or a
  value whose block the read-back refuses or whose block would have more than twice the UTF-8 bytes of the quoted
  value, from its opening quote to its closing one, without the spaces or tabs that follow it. It
  preserves the escape spellings and warnings of a double-quoted value.
  A single-quoted value keeps its quotes unless it needs double quotes to write a line break as `\n`.
- **Use the ISO date-time** writes `2024-01-01 10:00:00 +01:00` as `2024-01-01T10:00:00+01:00`.
- **Write the item as a flow mapping** writes `[part: one]` as `[{part: one}]`.
- **Use Lima's spelling** writes a `yaml-shared-scalar` (Lima §6), which YAML readers read alike, as the value that
  was read: `True` as `true`, `NULL` as `null`, `+3` as `3`, `1.` as `1.0` and `0x10` as `16`. A number keeps its
  digits: `+0.0000001` becomes `0.0000001`. A float such as `+1.50` offers **Quote the value** alone.
- **Quote the key** writes a plain key candidate (Lima §3 step 4), a key of a mapping that YAML reads as a plain
  scalar, in double quotes: `long name: x` as
  `"long name": x`. The first key of a sequence item, as in `- Step one: Preheat`, has its diagnostic and no quick
  fix: quote the key for a mapping, or the whole item for a string.

A pair has its braces whatever its key and its value need. The braces are the quick fix of the pair, and the quotes of
the key and the spelling of the value are the quick fixes of their own diagnostics. Strict mode reports the first
error alone: for `[a b: True]` that is the pair, with its braces, and after them the key and then the value, each
with its own fix. An error without a quick fix, such as `007`, which stays text, is the one that strict mode shows
until you have decided on it: the six migration quick fixes of what follows come then. Non-strict mode reports all of them at once. `[a: 1.]` becomes `[{a: 1.0}]`, where
`lint/float-spelling` warns as at every `1.0`. `[a: +1.50]` becomes `[{a: +1.50}]` and its value keeps its
diagnostics, with **Quote the value** as the one quick fix there.

Each of these six quick fixes is read back by itself, as the editor applies it. It is offered only when the document
with that one fix reads as it did: the same values of the same kinds under the same keys in their order, and the
same references at the same places of each text, with the Core recoveries that the fix does not end, each at the
place where its edits leave it. A reference is compared by its position in the decoded string, so the line and
column of a References diagnostic can move, as in a value that becomes a block. A fix that keeps the reading only
together with another is not offered. The read-back guards the reading and the Core recoveries that remain; that a
quick fix edits the text of its own diagnostic alone is held by the tests of the six.
**Quote the value**, the quick fix of `lint/float-spelling`, changes the value by intent: the float becomes
the text of its spelling. It is offered where the document with the two quotes stays within the document byte limit
and the spelling within the string length limit. Each request has a fixed budget of verification reads, and a fix
that they do not reach is not offered. A request at its diagnostic alone reaches it.

In strict mode, one of these six quick fixes is offered only at the first error of Core, and only where the reader
names what that error is: an implicit pair, a folded block scalar, a date-time outside Lima's forms, a spelling of
YAML, a plain key, or a quoted value that its line leaves open. Non-strict mode has to read that same occurrence at
the same place, and the document with the one fix has to pass the read-back above. With the fix made, strict mode
reads the document, or its first error has another code or another place, which can lie earlier in the file. What
lies behind the first error is not promised. **Quote the value** keeps its own rule, above.

An error that tells where strict mode stopped, and not in what, has no quick fix in strict mode. Strict mode reads
no quote as the value of a pair in a sequence, and none over several lines. In `[a: "]"]` it stops at the bracket in
the quotes, which ends the collection for it, and in `[a: "}"]` at the brace, which does not match it. It can also
stop at a no-break space, or another Unicode space, in the quotes of such a pair, which it takes for padding there:
in `[a: "␣#"]` and `[a: "␣,1"]`, with a no-break space for `␣`. In a quoted value over several lines whose first
line ends in a no-break space, it stops at that space as well. Non-strict mode offers the braces of these pairs and
the quick fix of that value, each under the read-back above: a value whose lines would join to a reference, as `$\`
at the end of one line and `{missing}` at the start of the next, has no quick fix in either mode.

Text read as Lima is **checked strictly by default**.

| Setting | Default | |
|---|---|---|
| `lima.diagnostics.enable` | `true` | Turn diagnostics on/off. |
| `lima.diagnostics.reader` | `yaml` | Select `yaml` or `lima` for Markdown and MDX front matter. |
| `lima.diagnostics.strict` | `true` | Use strict reading for diagnostics and reference navigation in text read as Lima. With this off, recoveries are warnings and hard errors still apply. The YAML reader runs Lima in non-strict mode. |
| `lima.diagnostics.ignoreUnresolvedReferences` | `true` | Suppress unresolved-document-reference and partial findings. Partial values need caller-provided context; document paths can be checked locally but share this conservative default. |

### Reference navigation

Hover an active `${key}` or `${nested.path}` document reference to see its
target, then use Go to Definition to jump to the target key's line. Hovering
over `$(key)` instead explains that the partial value is supplied by the
caller; partial references have no definition target. The same behavior is
available in Markdown and MDX front matter. For text read as Lima with
strict mode enabled, a Core error prevents resolving a reference target.

## Read in non-strict mode only (and not highlighted)

Diagnostics use non-strict mode for YAML and for Lima with `lima.diagnostics.strict` off.

- `>` and `>-` folded block scalars under a key. Strict mode refuses the
  header. With a Lima reader, use `|` or `|-`, where `^^` joins lines.
  Non-strict mode reads such a scalar as YAML 1.2.2 defines it and warns at
  its header. The grammar has no scope for the header and colours the lines
  under it as any other lines.
- A quoted value that continues on later lines, as the value of a key or
  of a sequence item. Strict mode refuses the opening line. Use a literal
  block where the value fits, or write one quoted line. Non-strict mode
  reads such a value with the extent and the line folding of
  YAML 1.2.2 and warns at its opening quote. The grammar ends a quoted
  string with its line and colours the later lines as any other lines.
- A scalar that YAML readers read alike and Lima spells otherwise
  (`yaml-shared-scalar`, Lima §6), such as `True`, `NULL`, `+3`, `1.` or
  `0x10`. Strict mode refuses it. Write
  Lima's spelling, or quote the text. Non-strict mode reads YAML's value and
  warns. The grammar colours the spelling as plain text.
- An unquoted key that YAML reads as a plain scalar, such as `long name`,
  `seo.title`, `/docs/a/` or `2 words` (a plain key candidate, Lima §3
  step 4). Strict mode refuses it. Quote the key. Non-strict mode reads the
  key with that spelling and warns. Its test admits no key
  that a YAML reader reads as anything other than that string, so `-1`
  stays malformed in both modes, and it refuses more than it must, so
  `_1.5` does too. The grammar has no
  scope for such a key, and a theme with semantic highlighting colours it
  as a property where the parser reads it.

## Not part of Lima (and so not highlighted)

- YAML anchors, aliases, tags, merge keys, directives, multi-document
  streams.
- References **1.0** `($key)` / `(%key)` syntax — in Lima 2 these
  are ordinary string content.

## Development

```sh
bun install         # also builds dist/ (via the `prepare` script)
bun test            # grammar scopes + diagnostic findings
bunx tsc --noEmit   # typecheck src/
bun run build       # rebuild dist/extension.js
bun run watch       # rebuild on change
```

`dist/` is a build artifact and is git-ignored. `bun install` regenerates
it through the `prepare` script, so a fresh checkout (or a `git clean`)
plus `bun install` leaves a working extension. `bun run watch` while
developing.

The parser is bundled from `../../js/src` so the checker and the published
`@limaformat/lima` package never drift. Grammar lives in `syntaxes/`; its
shared patterns come from `../shared/grammar-fragments.ts` (`bun run
generate:grammar-fragments` here). Every pattern is RE2 syntax — no
lookaround, backreference, atomic group or possessive quantifier — which
`bun test ../shared` checks with Go's `regexp/syntax`.
Unquoted keys and reference path components use Oniguruma's Unicode `\p{L}`,
`\p{M}`, and `\p{N}` properties. VS Code therefore follows the Unicode tables
in its bundled Oniguruma rather than Lima's fixed Unicode <!-- facts:language.unicode_version -->18.0<!-- /facts --> table at
newly assigned code points.

## License

ISC — see [LICENSE](./LICENSE). The bundled parser's tables of the key grammar
are generated from the Unicode Character Database, which is under the Unicode
License v3 — see [LICENSE-UNICODE](./LICENSE-UNICODE). The extension includes the `yaml` parser under its own ISC
license — see [THIRD-PARTY-NOTICES.txt](./THIRD-PARTY-NOTICES.txt). Part of the
[limaformat/lima](https://github.com/limaformat/lima) monorepo
(`editors/vscode`).
