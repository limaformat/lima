# Changelog

## [Unreleased]

- The minimum is now VS Code 1.90 (May 2024). Its extension host runs Node.js 20, which provides
  `String.prototype.isWellFormed()` for the bundled parser also where VS Code runs extensions outside Electron, on a
  remote host such as WSL, SSH or a dev container. See the official [VS Code 1.90 release notes][vscode-1.90].
- Under the YAML reader, the extension reports `yaml/syntax` for errors from the bundled YAML 1.2 parser and for aliases
  without an earlier anchor of the same name. The same front matter can now fail `lima check` in CI where it previously passed.
- `lima.diagnostics.reader` selects `yaml` (the default) or `lima` for Markdown and MDX front matter. The default adds
  `lint/yaml-refused-plain`, `lint/caret-join` and `lint/typed-key` and withholds fixes that insert `^^` in a folded
  block or add a colon to a compact date-time offset, and their hints say how to keep the value YAML reads. The YAML
  reader runs Lima in non-strict mode, as `lima check` does. `lima.diagnostics.strict` applies to Lima.
  Standalone `.lima` files use Lima and `SKILL.md` files use YAML. Hover and Go to Definition resolve document
  references in YAML-read front matter even when Core reports a recoverable condition.
- Lima 2.4 interpolates source references in quoted values as text. `$$` gives a literal dollar and a dollar
  decoded from an escape stays literal. A reference in quotes now has the diagnostics of a reference inside
  unquoted text: a mapping inserted into text is an error, a malformed reference is an error in strict mode and a
  warning otherwise, and so is an unresolved one where `lima.diagnostics.ignoreUnresolvedReferences`, on by default,
  is off.
- Highlight references as variables, quoted or not, and navigate quoted references. The quick fix uses a literal
  block for eligible multiline mapping values. On one line it preserves double-quoted escapes and their warnings.
  Single quotes switch to double quotes when a line break needs `\n`.
- Diagnostics follow Lima 2.4's non-strict reading of two more YAML forms (Lima §12.5): a scalar such as `True`,
  `+3` or `0x10` has the value of YAML 1.1 and the YAML 1.2 core schema where its number is in Lima's range, and an
  unquoted key such as `long name` or `/docs/a/` is that key. Such a key counts against the key length, the
  top-level entries and duplicates as any key does, so a document can now report `RESOURCE_LIMIT` or
  `DUPLICATE_KEY` there. Strict mode reports such a key as `UNSUPPORTED_YAML`. Two quick fixes follow: **Use Lima's
  spelling**, which keeps the digits of a decimal number and writes `0x10` as `16`, and **Quote the key**, which is
  not offered for the first key of a sequence item, nor where the quoted key and the spaces before its colon would
  be longer than 1,024 UTF-16 code units. Semantic tokens mark such a key as a property.
- An implicit pair has its braces as its own quick fix, whatever its key and its value need. Strict mode offers them
  at the pair, and then the fix of the key and that of the value at their own errors. Non-strict mode offers each at
  its own diagnostic. The braces turn `[a: 1.]` into `[{a: 1.}]`, and **Use Lima's spelling** then gives
  `[{a: 1.0}]`, at which `lint/float-spelling` warns as at any such float. `[a: +1.50]` becomes `[{a: +1.50}]`
  with the diagnostics of its value.
- Each of the six YAML migration quick fixes is read back by itself, as the editor applies it, and is offered only
  when the document with that one fix reads as before: the same value, and the same references at the same places
  of each text. **Quote the value** changes the value by intent, and is offered where the quoted spelling fits the
  limits of a document and of a string.
- In strict mode, a migration quick fix is offered at the first error of Core where the reader names its form and
  non-strict mode reads that occurrence at the same place, as at the pair of `[a b: True]` or at a quoted value that
  its line leaves open. The fix is offered only where strict mode then reads the document or stops at an error of
  another code or at another place. An error that tells only where strict mode stopped has none: in `[a: "]"]` and
  `[a: "}"]` it stops at the closer inside the quotes, and it can stop at a no-break space in the quotes of a pair,
  as in `[a: "␣#"]` with a no-break space for `␣`, or at one that ends the first line of a quoted value over several
  lines. Non-strict mode offers the braces of such a pair. Strict mode shows its first error of Core alone, so an
  error without a quick fix, such as `007`, stays until its author has decided, and the six migration quick fixes of
  what follows come then. Lint warnings and their quick fixes show beside it, as `lint/float-spelling` does at
  `+1.50`.
- `lint/float-spelling` reads the floats of YAML that Lima now converts, `+1.5` and `1.`, by its rule.
- Repeated interpolation of an array reuses its shape check and rendered text, so a document with many such
  references gets its diagnostics faster.

[vscode-1.90]: https://code.visualstudio.com/updates/v1_90

## [2.5.0] — 2026-12-18

- The literal block scalar quick fix now handles folded block scalars whose lines end in spaces or tabs.
- The bundled parser reads Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it.
- The grammar highlights such a key as a key and such a reference as one token.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- The date-time quick fix also drops a fraction of a second made of zeros, such as `.000`.
- The bundled parser reads, in non-strict mode, a quoted value that continues on later lines with the extent and the
  line folding of YAML 1.2.2, and warns at its opening quote. Strict mode refuses it as before.
- A quick fix for such a value, in both modes and checked as `lima check --fix` checks it: **Write the value on one
  line**, in its own quotes, or in double quotes with `\n` where the value has a line break. The diagnostic marks the
  opening line from its quote.

## [2.4.0] — 2026-12-17

- Quick fixes for folded block scalars, date-times with a space and a zone, and pairs in flow sequences, checked as
  `lima check --fix` checks them.
- These three warnings now mark the form itself instead of the start of its line.

## [2.3.0] — 2026-12-17

- The bundled parser reads Lima 2.2. It reads front matter faster, most under Node. Values, diagnostics and their order are unchanged.
- `lint/float-spelling` warns where a float loses digits when read, and a preferred quick fix quotes the value to keep its spelling.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to quote the key, naming the first
  character outside the key grammar.

## [2.2.0] — 2026-12-14

- Front matter is split by the parser's `splitFrontMatter`, as the front matter fences companion specifies. A
  Markdown or MDX file whose opening fence follows a byte order mark now has its front matter checked. Front matter
  that opens and never closes is reported as `frontmatter/unclosed` at its opening fence, where nothing was reported.
- The grammar highlights front matter whose opening fence follows one byte order mark, as the diagnostics read it.

## [2.1.0] — 2026-12-09

- The bundled parser reads Lima 2.1. With `lima.diagnostics.strict` off, every recovery is a warning. Among them are
  the three YAML forms that non-strict mode now reads: a folded block scalar under a key (`>` or `>-`), a date-time
  such as `2024-01-01 10:00:00 +0100`, and a `key: value` pair in a flow sequence. Strict mode refuses them as before.
- Two adjacent `---` fences in Markdown or MDX are empty front matter. The text below them was checked as Lima up to
  the next `---` line. A lone CR ends a line of front matter, as it does in the parser.
- The grammar takes a space and a tab as the whitespace of Lima's structure. A no-break space or another Unicode
  space no longer begins a comment before `#`, ends a key after `:` or begins a list item after `-`: the parser
  reads it as text.
- The ranges of all findings on a line are computed in one pass over the line. Each finding read its line again from
  the start.
- Of the extension's directory, the VSIX holds the files that `package.json` lists, with `package.json` and the
  README, which `vsce` packs beside its two manifests. A development build before packaging left its source map in
  the archive.
- The VSIX carries `LICENSE-UNICODE`, the license of the Unicode data behind the parser's key tables.

## [2.0.0] — 2026-12-08

The version now follows the Lima language's major version.

- All parser access uses the public Lima 2.0 API. The editor uses `parse` for diagnostics and
  `outline` for navigation and active tokens, including the `$$` literal-dollar escape.
- Key and comment spans provide semantic highlighting in Lima files and in Markdown and MDX front matter.
- The VS Code extension and language server are the maintained integrations. The tree-sitter grammar,
  Zed extension, JetBrains plugin, Emacs mode and Sublime syntax are shelved.
- The TextMate grammar recognises `|` and `|-`, zoned timestamps and doubled apostrophes. Its patterns are checked for RE2 compatibility.

## [0.4.1] — 2026-11-02

The bundled parser is that of `@limaformat/lima` 0.7.1, with the fixes from
the security review of 0.7. The version now matches the language server's.

## [0.3.0] — 2026-10-30

Highlighting and diagnostics follow Lima Core 1.2 and References 2.1: the
bundled parser is that of `@limaformat/lima` 0.7.0.

- Keys in any script and gendered keys (`größe`, `題名`, `autor*in`,
  `autor·in`) are highlighted and read as keys, and so are references to them
  (`${größe}`); the grammar uses the editor's Unicode classes (README).
- A document with a lone surrogate is reported as `INVALID_DOCUMENT`; new
  hints name whitespace other than spaces before a key and a FULLWIDTH COLON
  in place of `: `.

The minimum is now VS Code 1.82. Its extension host moved to Electron 25
(Chromium 114 / V8 11.4), which provides `String.prototype.isWellFormed()`;
the bundled parser uses that method to reject invalid Unicode scalar values.
See the official [VS Code 1.82 Electron update][vscode-1.82] and
[Electron 25 release notes][electron-25].

[vscode-1.82]: https://code.visualstudio.com/updates/v1_82#_electron-25-update
[electron-25]: https://www.electronjs.org/blog/electron-25-0

## [0.2.0] — 2026-10-28

Diagnostics follow Lima Core 1.1: the bundled parser is that of
`@limaformat/lima` 0.6.0, which reads strictly, as the extension does.

- A line that belongs to no structure is reported where it stands: one
  indented after a value, which opens no block (the lines after a YAML `>`,
  `|-` or `|+`, a key indented by a tab), and an unrecognised line — a key
  without its `: `, an invalid key, a YAML `---` / `...` marker — as
  `UNRECOGNIZED_LINE`. The message names a YAML marker and what Lima writes
  instead.
- A sequence at its key's own column (`tags:` / `- a`), as YAML writes it,
  is a sequence, not an error.
- Indentation is spaces only: a line indented by other whitespace, such as a
  pasted U+00A0, is reported.
- An object item's later keys stand at its first key's column; another
  column is reported.

## [0.1.0] — 2026-09-14

Adopted into the `limaformat/lima` monorepo (`editors/vscode`) from its
earlier home. Publisher is now `limaformat`; the license is ISC, matching
the rest of the project.

### Grammar rewrite for the current specs

- References **2.0**: `${document.path}` and `$(partial.path)` are
  recognised as reference tokens (unquoted scalars and flow values only —
  literal inside quoted strings). The old `($key)` / `(%key)` References
  1.0 highlighting is removed; those are ordinary strings in 2.0.
- Block scalars: only `|` is a marker. `>` (folded) is not part of Lima
  and is no longer treated as one.
- `^^` continuation lines are matched at the start of the line, per
  Lima Core §6.1.6 (previously matched at end of line).
- Double-quoted strings: the escape set matches §6.1.2 exactly (`\0` is
  not valid and is now flagged); an unknown `\x` is marked
  `invalid.illegal`.
- Single-quoted strings: `\'` is the one escape and `\\` is a literal
  two-character run, per §6.1.3.
- Dates also match ISO 8601 with an explicit `Z`/offset.

### Added

- **Live diagnostics.** The Lima parser (bundled from the monorepo source,
  so it never drifts from the published package) runs on `.lima` files and
  Markdown / MDX frontmatter as you type and reports the spec's diagnostics
  — duplicate keys, invalid dates, unknown escapes, unterminated strings,
  bad flow syntax, resource limits — each with its code. Strict by default;
  configurable via `lima.diagnostics.*`.
- Markdown / MDX frontmatter injection: the leading `---` … `---` block is
  highlighted as Lima.
- Tests: `test/grammar.test.ts` (scope assertions via `vscode-textmate`)
  and `test/diagnostics.test.ts` (findings from the bundled parser). An
  esbuild bundle step and a `tsc` typecheck run in CI.
