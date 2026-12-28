# Lima Language Server

The Lima language server speaks the Language Server Protocol. Any editor with
an LSP client can use it. It is tested with VS Code.

The package provides the command `lima-language-server`, which serves one
client on standard input and output. It has no programmatic API.

Document and partial references in plain, quoted and block values have semantic highlighting and hover information.

## Front matter reader

Set `lima.diagnostics.reader` to `yaml` (the default) or `lima` for Markdown and MDX front matter.
Put `{ "lima": { "diagnostics": { "reader": "lima" } } }` in `initializationOptions` or in the `settings`
of a `workspace/didChangeConfiguration` notification.
Standalone `.lima` files always use Lima. Files named `SKILL.md`, regardless of case, always use YAML.
The server reads front matter under the YAML setting with non-strict Lima, as `lima check` does, with the same hints
and compatibility warnings `lint/yaml-refused-plain`, `lint/caret-join` and `lint/typed-key`. Up to Lima's document
byte limit, it also reports `yaml/syntax` for errors from Eemeli Aro's YAML 1.2 parser and for aliases without an
earlier anchor of the same name. A line can have both a Lima warning and a `yaml/syntax` error. Hover and Go to
Definition use the same reading as diagnostics. For text read as Lima with strict mode enabled, a Core error
prevents resolving a reference target.

| Setting | Default | Description |
|---|---|---|
| `lima.diagnostics.reader` | `yaml` | Select `yaml` or `lima` for Markdown and MDX front matter. |
| `lima.diagnostics.strict` | `true` | Use strict reading for diagnostics and reference navigation in text read as Lima. The YAML reader runs Lima in non-strict mode. |
| `lima.diagnostics.ignoreUnresolvedReferences` | `true` | Suppress unresolved-document-reference and partial diagnostics. Partial values need caller-provided context. |

## Float spelling

In `.lima` files and Markdown or MDX front matter, `lint/float-spelling`
warns where a float loses digits when read, as `lima check` does. For example,
`version: 1.10` reads as the number 1.1. The preferred quick fix **Quote the
value** replaces `1.10` with `"1.10"` to keep its spelling as a string.

The warning uses the non-strict Core inspection in both editor modes. A
recoverable condition can be an editor error in strict mode while floats in
the inspected value still receive warnings. If Core cannot read the document
even in non-strict mode, it returns no value and there are no float warnings,
as with `lima check`.

## YAML migration quick fixes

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

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE). The bundle in `dist/` also
holds the Lima parser's tables of the key grammar, generated from the Unicode
Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE-UNICODE)),
and the code of `yaml`, `vscode-languageserver`, `vscode-languageserver-textdocument`
and the packages they need, each under its own license
([THIRD-PARTY-NOTICES.txt](https://github.com/limaformat/lima/blob/main/editors/lsp/THIRD-PARTY-NOTICES.txt)).
All three files are in the package.
