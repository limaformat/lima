# Lima Language Server

The Lima language server speaks the Language Server Protocol. Any editor with
an LSP client can use it. It is tested with VS Code.

The package provides the command `lima-language-server`, which serves one
client on standard input and output. It has no programmatic API.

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

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE). The bundle in `dist/` also
holds the Lima parser's tables of the key grammar, generated from the Unicode
Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE-UNICODE)),
and the code of `vscode-languageserver`, `vscode-languageserver-textdocument`
and the packages they need, each under its own license
([THIRD-PARTY-NOTICES.txt](https://github.com/limaformat/lima/blob/main/editors/lsp/THIRD-PARTY-NOTICES.txt)).
All three files are in the package.
