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

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE). The bundle in `dist/` also
holds the Lima parser's tables of the key grammar, generated from the Unicode
Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE-UNICODE)),
and the code of `vscode-languageserver`, `vscode-languageserver-textdocument`
and the packages they need, each under its own license
([THIRD-PARTY-NOTICES.txt](https://github.com/limaformat/lima/blob/main/editors/lsp/THIRD-PARTY-NOTICES.txt)).
All three files are in the package.
