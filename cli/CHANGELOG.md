# Changelog

All notable changes to `@limaformat/cli` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The package's major version follows the Lima language's major version.

## [Unreleased]

- The default YAML reader reports `yaml/syntax` for errors from the bundled YAML 1.2 parser and for aliases without
  an earlier anchor of the same name. The YAML syntax check runs up to Lima's document byte limit. The check and
  the GitHub Action can now fail in CI for front matter that previously passed with warnings.
- A fix is read back with Lima 2.4's References, which interpolates source references in quoted values as text.
  `$$` gives a literal dollar and a dollar decoded from an escape stays literal. `lima check` reads with Core, which
  keeps quoted text as it is, so a malformed or unresolved reference in quotes gives no finding.
- `--fix` and `--diff` use a literal block for a multiline quoted mapping value when both readings are preserved.
  On one line a double-quoted value keeps its escape spellings, including refused escapes and their warnings.
  A single-quoted value takes double quotes only when it needs to write a line break as `\n`.
- The check reads two more YAML forms, each with an `UNSUPPORTED_YAML` warning. A `yaml-shared-scalar` (Lima §6),
  which YAML readers read alike, such as `True`, `NULL`, `+3`, `1.` or `0x10`, has YAML's value where its number is
  in Lima's range. A plain key candidate (Lima §3 step 4), an unquoted key that YAML reads as a plain scalar, such
  as `long name`, `seo.title`, `/docs/a/` or `-a1`, is the key of that spelling. Such a key was an
  `UNRECOGNIZED_LINE` or `INVALID_FLOW_SYNTAX` warning before, and its line, member or pair was not read. A key that
  starts as a number or a date does, with a digit or a point after any signs, underscores and commas, such as `-1`,
  `2000-1-2 2:3:4 Z` or `+-5`, stays malformed, as do `2 words` and `.v2`, which the test does not look past. So does
  one with a tab, a control character, U+0085, U+2028 or U+2029, one whose colon stands more than 1024 characters
  beyond its start, and one at the start of a line that starts with `---`. A sequence item such as
  `- Step one: Preheat` is now the mapping that YAML reads, where it was a string. A nested collection under such a
  key in an inline mapping, `{a.b: [1]}`, is now the error it is under any other key. Such a key is measured
  against the key length of 128 code points, its second occurrence in a mapping is a `DUPLICATE_KEY`, and under `p:`
  the lines `a.b: 1` and `- item` are now a mapping. A number has no bound on its spelling, so `0x` with enough zeros
  before its digits to pass the string bound is now that number, where it was a `RESOURCE_LIMIT`.
- The Skills profile checks the value that YAML gives a field, now also for the two forms above: `description: True`
  is a boolean, and the skill fails `skills/description`.
- `--fix` and `--diff` fix both forms: the scalar takes Lima's spelling of the value read (`true`, `null`, `3`, `1.0`,
  `16`), and a key of a mapping takes double quotes. A number keeps its digits, so that a YAML reader reads the type
  and the zero it read: `+0.0000001` becomes `0.0000001` and `-0.` becomes `-0.0`. The first key of a sequence item
  has no fix, and its hint names both ways to write it. These keep their finding: a float such as `+1.50`, at which
  `lint/float-spelling` warns, a boolean or number whose spelling a reference inserts into text, or could insert
  once a partial `$(name)` is supplied, and a key that with its quotes and padding would be longer than the 1,024
  UTF-16 code units the bundled YAML parser allows a key on one line. Where References cannot read the file, as with
  an unresolved reference, no fix of these forms is written, and `--fix` names the reason:
  `fixes blocked by References UNRESOLVED_REFERENCE`.
- `lint/float-spelling` reads the floats of YAML that Lima now converts, `+1.5` and `1.`, by its rule.
- `--reader yaml|lima` selects the expected reader for `lima check` and defaults to `yaml`. The GitHub Action takes
  the same choice as its `reader` input.
- Three lint warnings apply only to files using the `yaml` reader. They report plain text YAML refuses
  (`lint/yaml-refused-plain`), literal block lines where Lima interprets `^^` as a join (`lint/caret-join`), and
  unquoted text keys that YAML gives another type (`lint/typed-key`).
- A pair in a flow sequence takes its braces in the pass that fixes its key and its value, whatever they take:
  `[a b: True]` becomes `[{"a b": true}]`, `[a: 1.]` becomes `[{a: 1.0}]`, and `[a: +1.50]` becomes `[{a: +1.50}]`
  with the findings of its value. An item that is no pair, such as `bare:`, keeps its reading and its finding.
- A fix is read back for what References will execute as well as for the value of today: the references of each
  text, at their places. A quoted value whose lines would join into another reference keeps its lines, also where
  the joined text has the same value as long as no partial is supplied.
- A pass starts from the text and the reading that the pass before verified, so a file takes fewer reads of its
  budget. A literal block of more than twice the UTF-8 bytes of the quoted value it replaces is not written: the
  value goes onto one line. Repeated interpolation of an array reuses its shape check and rendered text, so a file
  with many such references is read back faster.

### Changed

- `lima check --reader lima --fix` migrates a page to Lima. Checking, previewing and fixing use the same reader
  for each file, so a migration report agrees with a fresh check of the written file. YAML always applies to skills,
  and `--profile skills --reader lima` exits with status 2. In YAML mode the fixer keeps folded blocks that would
  need `^^` joins and date-times with compact offsets as written, preserving what the YAML reader sees, and their
  hints say how to keep that value. A file that is a hard link to a selected skill is read as YAML, as the skill is.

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
