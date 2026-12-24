# Changelog

All notable changes to `@limaformat/cli` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The package's major version follows the Lima language's major version.

## [Unreleased]

- Lima 2.4 interpolates source references in quoted values as text. `$$` gives a literal dollar and a dollar
  decoded from an escape stays literal. Strict References mode now refuses malformed or unresolved references
  in quotes that Lima 2.3 read as text.
- `--fix` and `--diff` use a literal block for a multiline quoted mapping value when both readings are preserved.
  On one line a double-quoted value keeps its escape spellings, including refused escapes and their warnings.
  A single-quoted value takes double quotes only when it needs to write a line break as `\n`.

## [2.5.0] — 2026-12-18

- `lima check --fix` and `--diff` fix a fourth YAML form, a quoted value of an entry or a sequence item that closes
  on a later line. The value goes on one line in its own quotes, or, where it has a line break, on one line in double
  quotes with `\n`. It stays quoted, so a `${…}`, `$(…)` or `$$` in it stays text. The bundled parser reads the form
  in non-strict mode with the extent and the line folding of YAML 1.2.2 and reports it once, at its opening quote.
- `lima check --fix` and `--diff` now include fixes for folded block scalars whose lines end in spaces or tabs.
- The bundled parser reads Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- The date-time fix also drops a fraction of a second made of zeros, such as `.000` in `2023-03-10T17:00:00.000Z`,
  which names the same instant for YAML and Lima.

## [2.4.0] — 2026-12-17

- `lima check --fix` fixes three YAML forms that Lima reads as YAML does: folded block scalars, date-times with a
  space and a zone, and pairs in flow sequences. `--diff` shows the fixes without writing. Every fix is read back
  and must keep the value. Skill files are never edited.

## [2.3.0] — 2026-12-17

- The bundled parser reads Lima 2.2. It reads front matter faster, most under Node. Values, diagnostics and their order are unchanged.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to quote the key, naming the first
  character outside the key grammar.
- Excluding one hard link on macOS leaves the file's other names available to check.

## [2.2.0] — 2026-12-14

- `--exclude <path>` leaves a file out of a run, or a directory with all that is under it. The path is literal, as a
  path to check is, and the option can be given more than once. A walk does not enter an excluded directory. A path
  of the command line is left out without a line where its spelling or its real path is an excluded path or is under
  one. An excluded path that names nothing has one line on standard error and changes no exit status.
  [Which files are checked](https://github.com/limaformat/lima/blob/main/cli/README.md#which-files-are-checked)
- A run that checks no file says so in one line on standard error: every file was excluded, or its paths lead to no
  Markdown file. Its exit status is what it was before. A usage error is all that its run says: such a run has
  neither this line nor the line of an excluded path.
- The GitHub Action has the input `exclude`, one path on each line, each of which the command gets as one
  `--exclude=<line>`.
  [GitHub Actions](https://github.com/limaformat/lima/blob/main/cli/README.md#github-actions)
- The pre-commit hook `lima-check` checks the staged Markdown files of a commit. Its repository is
  `limaformat/lima-pre-commit`, whose tags are the versions of the command, `v<version>`, so that
  `pre-commit autoupdate` follows its releases. It needs pre-commit 4.7.0 or later.
  [pre-commit](https://github.com/limaformat/lima/blob/main/cli/README.md#pre-commit)

## [2.1.0] — 2026-12-11

- `lima check [path…]` checks the front matter of Markdown files and reports what Lima rejects and what it reads
  differently from what the author likely meant, each finding with its file, line, column in code points, rule id,
  message and hint. A file is checked whatever its extension, and a directory is walked for `.md`, `.markdown` and
  `.mdx` files. A path may be a link or lead through one, a walk passes links by, and a file that several paths reach
  is checked once. A file is checked only when its path is Unicode text: valid UTF-8, and on Windows well-formed
  UTF-16.
  [Which files are checked](https://github.com/limaformat/lima/blob/main/cli/README.md#which-files-are-checked)
- The findings are the diagnostics of non-strict Lima Core under their codes, a recovery as a warning and what the
  reader refuses as an error, `frontmatter/unclosed` for front matter that does not close, and
  `lint/float-spelling` for a float whose spelling its number does not keep, such as `1.10`.
- A file named `SKILL.md` is also checked against the front matter rules of the Agent Skills specification, under
  rule ids that start with `skills/`, as a skill of the directory on the path that led to it. `--profile skills` and
  `--profile none` select the profile for every file or for none.
  [Agent Skills profile](https://github.com/limaformat/lima/blob/main/cli/README.md#agent-skills-profile)
- `--format text`, the default, writes one line for each finding, `--format github` workflow commands for
  annotations in GitHub Actions, and `--format json` one versioned object.
- Warnings are advisory. The exit status is 0 for a run without an error, 1 for an error, or for a warning with
  `--fail-on-warnings`, and 2 for a run that is incomplete: a wrong command line, a file that could not be read, or
  output that could not be written.
- The GitHub Action `limaformat/lima/actions/check` runs the command in a workflow, at the tag of a release:
  `uses: limaformat/lima/actions/check@cli/v<version>`. It is a JavaScript action that runs
  `lima check --format github` from the source at that tag, with the runner's own Node.js: it installs nothing, and it
  leaves the job's `PATH` and Node.js alone. It has inputs for the paths, the profile and `--fail-on-warnings`, and the
  exit status of the command as its output. On a runner whose Node.js is older than the minimum of the command, it
  ends with status 2.
  [GitHub Actions](https://github.com/limaformat/lima/blob/main/cli/README.md#github-actions)
