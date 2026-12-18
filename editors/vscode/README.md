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
  highlighted where they are active (including unquoted scalars and flow values). `$$` represents a literal dollar in active text. Quoted strings keep all three spellings literal.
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

The `lint/float-spelling` warning matches `lima check`. For example,
`version: 1.10` reads as the number 1.1. The preferred quick fix **Quote the
value** replaces `1.10` with `"1.10"` to keep its spelling as a string.

The warning uses the non-strict Core inspection in both editor modes. A
recoverable condition can be an editor error in strict mode while floats in
the inspected value still receive warnings. If Core cannot read the document
even in non-strict mode, it returns no value and there are no float warnings,
as with `lima check`.

For a file moving to a Lima reader, four quick fixes make the same edits as `lima check --fix`:

- **Use a literal block scalar** turns a folded `>` or `>-` into `|` or `|-`, with `^^` on joined lines. A YAML
  reader reads those carets as text. It also writes a quoted value that continues on later lines under its key as `|`
  or `|-`, where the value has a line break.
- **Write the value on one line** joins a quoted value that continues on later lines, in its own quotes. Where its
  value has a line break and no literal block scalar can stand, in an item of a sequence or before a comment, the
  line is in double quotes with `\n`. Strict mode words its refusal of such a value differently and offers the same
  fix.
- **Use the ISO date-time** writes `2024-01-01 10:00:00 +0100` as `2024-01-01T10:00:00+01:00`.
- **Write the item as a flow mapping** writes `[part: one]` as `[{part: one}]`.

A quick fix is offered only when the edited document reads to the same value. Each request has a fixed
budget of verification reads; a form it does not reach gets no quick fix.

Checking is **strict by default** (an editor is where you want that
feedback). Settings:

| Setting | Default | |
|---|---|---|
| `lima.diagnostics.enable` | `true` | Turn diagnostics on/off. |
| `lima.diagnostics.strict` | `true` | Strict mode. Off checks as a non-strict reader does: each specified recovery is a warning. Hard errors still apply. |
| `lima.diagnostics.ignoreUnresolvedReferences` | `true` | Suppress unresolved-document-reference and partial findings. Partial values need caller-provided context; document paths can be checked locally but share this conservative default. |

### Reference navigation

Hover an active `${key}` or `${nested.path}` document reference to see its
target, then use Go to Definition to jump to the target key's line. Hovering
over `$(key)` instead explains that the partial value is supplied by the
caller; partial references have no definition target. The same behavior is
available in Lima frontmatter in Markdown and MDX.

## Read in non-strict mode only (and not highlighted)

- `>` and `>-` folded block scalars under a key. Strict mode refuses the
  header — use `|` or `|-`, where `^^` joins lines. With
  `lima.diagnostics.strict` off, the diagnostics follow non-strict mode,
  which reads such a scalar as YAML 1.2.2 defines it and warns at its
  header. The grammar has no scope for the header and colours the lines
  under it as any other lines.
- A quoted value that continues on later lines, as the value of a key or
  of a sequence item. Strict mode refuses the unclosed quote — write the
  value on one line, or under its key with `|` or `|-`. With
  `lima.diagnostics.strict` off, the diagnostics follow non-strict mode,
  which reads such a value as YAML 1.2.2 defines it and warns at its
  opening quote. The grammar ends a quoted string with its line and
  colours the later lines as any other lines.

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
License v3 — see [LICENSE-UNICODE](./LICENSE-UNICODE). Part of the
[limaformat/lima](https://github.com/limaformat/lima) monorepo
(`editors/vscode`).
