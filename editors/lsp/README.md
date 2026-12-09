# Lima Language Server

The Lima language server speaks the Language Server Protocol. Any editor with
an LSP client can use it. It is tested with VS Code.

## Programmatic use

The command `lima-language-server` serves one client on standard input and
output. An integration that runs the server in a process of its own, on
streams of its own, imports the function the command calls:

```js
import { createLimaLanguageServer } from "@limaformat/lima-language-server/dist/server.js";

const server = createLimaLanguageServer(input, output, { debounceMs: 300 });
```

This is supported API in every 2.x release: the path of the module, the name
of the function and what follows here.

- `input` and `output` are Node.js streams, a `Readable` and a `Writable`,
  that carry the protocol's messages. The server listens on them when the
  function returns.
- `options.debounceMs` is the time in milliseconds between a change to a
  document and its diagnostics. It is 300 where the option is left out.
- The result has three members. `connection` is the connection of
  `vscode-languageserver` 9, the library the module bundles. `documents`
  holds the open documents: its `documents` is that library's
  `TextDocuments`. `dispose()` stops the server: it cancels the diagnostics
  that are pending, empties the server's caches and disposes the connection,
  which then reads and writes no message.

Importing the module starts no server.

A server takes over the process it runs in, which is why it needs one of its
own. The bundled library ends that process with `process.exit`: when `input`
ends or closes, at the protocol's `exit` notification, and, once an
`initialize` request has named the client's process, when that process is
gone. The exit status is 0 after a `shutdown` request and 1 otherwise.
`dispose()` does not give the process back: the library's listeners stay on
`input`, so the end of `input` ends the process after `dispose()` as before
it. A program that has to outlive the server starts it in a child process.

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE). The bundle in `dist/` also
holds the Lima parser's tables of the key grammar, generated from the Unicode
Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/editors/lsp/LICENSE-UNICODE)),
and the code of `vscode-languageserver`, `vscode-languageserver-textdocument`
and the packages they need, each under its own license
([THIRD-PARTY-NOTICES.txt](https://github.com/limaformat/lima/blob/main/editors/lsp/THIRD-PARTY-NOTICES.txt)).
All three files are in the package.
