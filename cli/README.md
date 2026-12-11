# lima check

`lima check` reads the front matter of Markdown files as [Lima](https://github.com/limaformat/lima#readme) reads it
and reports, with the file, the line, the column and a hint, what Lima rejects and what Lima reads differently from
what the author likely meant. The files stay as they are and the site keeps its reader: nobody switches parsers to
learn what a stricter one says.

```sh
npx @limaformat/cli check docs
```

The package provides the command `lima`. It runs on Node.js <!-- facts:packages.cli_node_minimum_version -->24.18.0<!-- /facts --> or later and on Bun, and it has no
dependency: it bundles the Lima reader. It has no programmatic API.

## Usage

```text
Usage: lima check [options] [--] [path...]
       lima --help | --version

Check the front matter of Markdown files: what Lima rejects, and what it reads
differently from what the author likely meant.

A path is a file or a directory, or a link to one. A file is checked whatever
its extension. A directory is walked recursively for .md, .markdown and .mdx
files, hidden directories included, without .git and node_modules, and without
following a link. No pattern is expanded and no ignore file is read. Without a
path, the working directory is checked.

Options:
  --format text|github|json  How the findings are written (default: text)
  --profile skills|none      Check every file as an Agent Skills SKILL.md, or
                             none (default: each file named SKILL.md)
  --fail-on-warnings         Exit with status 1 on a warning too
  -h, --help                 Show this help
  --version                  Show the version

Exit status:
  0  Every file was checked, and none has an error
  1  A file has an error, or a warning with --fail-on-warnings
  2  The check is incomplete: wrong usage, a file that could not be read, or
     output that could not be written
```

## Which files are checked

A path that names a file is checked whatever its extension. A path that names a directory is walked recursively for
files whose names end in `.md`, `.markdown` or `.mdx`, in any case of these letters. The walk enters hidden
directories, so that `.github/skills/` is checked, and passes by directories named `.git` and `node_modules`. No
ignore file is read and no pattern is expanded: a shell expands `docs/*.md` before `lima` sees it, and a path that
names no file or directory is a usage error.

A path of the command line goes to the operating system as it was typed, and the system resolves its `..`, a
separator at its end and its links. A path that is a link, or that leads through one, is the file or the directory
that the link leads to, and `page.md/` names nothing where `page.md` is a file. A walk does not follow a link that
it finds, a symbolic link or a junction: it ends, and it stays in the tree that a path names. This is the one
difference from yamllint in which files are selected: yamllint checks a linked file that a walk finds.

A file is checked once, whatever paths reach it. It is known by its real path: where it is, without a link on the
way and in the spelling of the file system. A link and the file that it leads to are one file, and so are
`demo/SKILL.md` and `DEMO/SKILL.MD` where the file system knows no case. The output names each file by the path that
led to it, from the working directory, and orders the files by these paths with `/`, by code units. Of several paths
to one file, the first in that order names it. Where a `..` follows a link, the spelling of a path leads elsewhere
than the system does, and the file is named by where it is. A path of the command line that the system cannot
resolve, or that leads to a path that is not Unicode text, is named from the working directory where none of its
parts is `..`, and otherwise as it was typed. On Windows, no path leads from the working directory to a file on
another volume, and the file is named by its absolute path.

A file is checked only when its path is Unicode text. On Linux and macOS a name is bytes, which must be valid UTF-8.
On Windows a name is UTF-16, which must be well-formed: no surrogate stands alone in it. Any other path is reported
on standard error with its bytes, or on Windows with its code units, and skipped, and the run is incomplete: no text
names such a file, and the text that stands for it can name another. The rule holds in two places: for the real path
that a path of the command line leads to, and for the name of a Markdown file or of a directory that a walk finds.
It cannot hold for a path of the command line as it is typed. Node.js decodes the arguments before the program sees
them, so an argument that is not text arrives as other text, which names nothing or names another file. The same
goes for a name on Windows wherever the runtime gives the program other text for a lone surrogate.

A file is read as UTF-8, and a byte order mark at its start counts as the first character of the first line. It is
opened once and read to its end, or to one byte beyond 128 MiB. The run is incomplete for a file that is not UTF-8,
that is larger than 128 MiB or that cannot be read, and for a directory that cannot be read. What could not be
checked is written to standard error once the files are selected, in the order of the paths. A path has one line
there. More than one step can fail for it, and which do depends on the system: of its reasons, the line has the
first by code units.

One more limitation is Node.js's own. Where a file system lists its entries without their types, Node.js asks each
entry what it is while it reads the directory, and an entry that vanishes in that moment fails the reading of the
whole directory. The directory is then reported as one that cannot be read, its other files are not checked, and the
run is incomplete.

## What is reported

The front matter is the text between two lines of `---`, as the
[front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md) companion says. A
file without front matter has no finding, unless the profile below asks front matter of it. The text is read as
non-strict Lima Core reads it, by [`inspectCore`](https://github.com/limaformat/lima/blob/main/js/README.md#core-inspection).

| Rule id | Severity | Finding |
| --- | --- | --- |
| A Core code such as `DUPLICATE_KEY` | warning | What Lima reads with a recovery: YAML that strict Lima refuses. Every occurrence is reported. [Diagnostics](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#10-diagnostics) |
| A Core code such as `INVALID_FLOW_SYNTAX` | error | What Lima does not read. The reader stops at the first error of a file. |
| `frontmatter/unclosed` | error | An opening `---` that no line closes. |
| `lint/float-spelling` | warning | A float whose spelling its number does not keep. |
| `skills/…` | error, or warning | The [Agent Skills profile](#agent-skills-profile). |

A finding has the line of the file and the column in Unicode code points, both from 1. A condition of a whole
document, such as its size limit, has a line and no column. The findings of a file come in this order: those of Core
as the reader delivers them, then the floats, then the profile. A rule id is stable across releases.

Warnings are advisory. They are written, and the exit status stays 0 unless `--fail-on-warnings` is given.

### `lint/float-spelling`

Lima reads `version: 1.10` as the number 1.1, as YAML does, and whoever takes the number never sees the last zero.
The rule warns once at each float of the value

- whose fractional part is written with a `0` at its end: `1.0`, `1.10`, `2.50`, `1.20e3`, or
- whose decimal is not the one its number has: `1.0000000000000001` is the number 1.

Another notation of the same decimal is fine: `0.5`, `.5`, `1e03`. A quoted string, a key, a comment and the text of
a block scalar are no floats. The rule knows no field names, so it also warns of a price such as `2.50`, where the
number is what is meant: quote a value only if its spelling matters.

## Agent Skills profile

A file named `SKILL.md`, in any case of these letters, is also checked against the front matter rules of the
[Agent Skills specification](https://agentskills.io/specification), as `docs/specification.mdx` of
[agentskills/agentskills](https://github.com/agentskills/agentskills) has them at commit `83021e2`. `--profile skills` checks every file so, and
`--profile none` no file.

A file is a skill by the path that led to it, and a skill of the directory on that path, as an agent finds a skill
where it is linked: a `SKILL.md` that is a link to a file of another name is checked as a skill of the directory of
the link, and a skill in a linked directory that a path of the command line names is checked against the name of the
link. On macOS and Windows, a path that is typed in another case than the file system has is checked against the
name as it was typed, from whatever working directory: `DEMO/SKILL.md` is a skill of the directory `DEMO`, also
where the file system calls it `demo`.
Of several paths to one file, the one that names the file in the output decides.

| Rule id | Severity | Rule |
| --- | --- | --- |
| `skills/front-matter` | error | The file has front matter. |
| `skills/name` | error | `name` is required: a string of 1 to 64 characters, of lowercase letters, digits and hyphens, without a hyphen at its start or its end and without two in a row, and equal to the name of the directory of the file. |
| `skills/description` | error | `description` is required: a string of 1 to 1024 characters that is not blank. |
| `skills/license` | error | `license`, if present, is a string. |
| `skills/compatibility` | error | `compatibility`, if present, is a string of 1 to 500 characters. |
| `skills/metadata` | error | `metadata`, if present, is a mapping, and each of its members is a string: `version: "1.0"`, not `version: 1.0`. |
| `skills/allowed-tools` | error | `allowed-tools`, if present, is a string. |
| `skills/unknown-field` | warning | The specification names no other field. Additional properties belong in `metadata`. |

A finding stands at the value it concerns, at the key where the value is a collection, and at the opening fence for a
required field that is missing. A character is a Unicode code point. Where the specification leaves a reading open,
the profile reads as the specification's reference validator `skills-ref` does at the same commit: the letters and
digits of a name are those of any script, a name and the name of its directory are compared after NFKC
normalisation, and a description is blank where Python's `str.strip()` leaves nothing of it. Front matter that Lima
does not read has the error of Lima and no finding of the profile.

## Output formats

For a file `page.md`

```markdown
---
title: Field notes
version: 1.10
draft: True
---
# Field notes
```

`--format text`, the default, writes one line for each finding. A finding of a whole document has no column.

```text
page.md:4:8: warning UNSUPPORTED_YAML unsupported YAML scalar: "True". Quote the value or use Lima's spelling
page.md:3:10: warning lint/float-spelling 1.10 reads as the number 1.1. Quote the value if its spelling matters: "1.10"
```

`--format github` writes the workflow commands that GitHub Actions shows as annotations, with the rule id as the
title and `/` in the path on every system. An absolute path of Windows is written the same way, and its colon is
escaped as in every property: `file=D%3A/docs/page.md`.

```text
::warning file=page.md,line=4,col=8,title=UNSUPPORTED_YAML::unsupported YAML scalar: "True". Quote the value or use Lima's spelling
::warning file=page.md,line=3,col=10,title=lint/float-spelling::1.10 reads as the number 1.1. Quote the value if its spelling matters: "1.10"
```

`--format json` writes one object. `column` and `hint` are `null` where a finding has none. `version` changes when
the shape of the object does.

```json
{
  "version": 1,
  "findings": [
    {
      "file": "page.md",
      "line": 4,
      "column": 8,
      "severity": "warning",
      "ruleId": "UNSUPPORTED_YAML",
      "message": "unsupported YAML scalar: \"True\"",
      "hint": "Quote the value or use Lima's spelling"
    },
    {
      "file": "page.md",
      "line": 3,
      "column": 10,
      "severity": "warning",
      "ruleId": "lint/float-spelling",
      "message": "1.10 reads as the number 1.1",
      "hint": "Quote the value if its spelling matters: \"1.10\""
    }
  ]
}
```

A message and a path can hold text of the file and of its name. In the JSON it is that text. As text, a control
character, a line break or a bidirectional control in a line is written as its `\u` escape, as the reader writes
them in its own messages, and in a workflow command a character is escaped as the command needs it. What is no
finding goes to standard error: a file that cannot be read, a wrong command line, output that cannot be written.
Lines end with LF on every system.

## Exit status

| Status | Meaning |
| --- | --- |
| `0` | Every file was checked, and none has an error. Warnings are written. |
| `1` | Every file was checked, and one has an error, or a warning with `--fail-on-warnings`. |
| `2` | The check is incomplete: a wrong command line, a path that names nothing, a file that could not be read or decoded, or output that could not be written, to a full disk or to a pipe that its reader has closed. It takes precedence over `1`. |

## GitHub Actions

The action checks the repository of a workflow, and GitHub shows each finding as an annotation at its line.

```yaml
- uses: limaformat/lima/actions/check@cli/v2.1.0
```

It runs after the step that checks the repository out, and runs `lima check --format github` in the workspace of the
job, where a relative path starts. The step ends with the [exit status](#exit-status) of the command: an error fails
it, and a warning does not unless `fail-on-warnings` says so. What keeps the command from running ends the step with
status `2`.

```yaml
- uses: limaformat/lima/actions/check@cli/v2.1.0
  with:
    paths: |
      docs
      README.md
    fail-on-warnings: true
```

| Input | Default | Meaning |
| --- | --- | --- |
| `paths` | The workspace | The files and directories to check, one on each line. A line is one path as it is written, whatever it holds: nothing splits it, expands it or reads it as an option. |
| `profile` | Each file named `SKILL.md` | `skills` or `none`, as [`--profile`](#agent-skills-profile) takes them. |
| `fail-on-warnings` | `false` | `true` fails the step for a warning too. |

| Output | Meaning |
| --- | --- |
| `exit-status` | The [exit status](#exit-status) of the command, by which a later step tells findings that fail the step, `1`, from an incomplete check, `2`. It is empty where the command did not run, as on a runner that is too old. |

The ref names the version. GitHub fetches the action with the whole repository at that ref, and the action runs the
command from the source there: at the tag `cli/v2.1.0`, the command of that release, so the action and the command
are of one release. A release tag is never moved. Whoever pins a commit names the commit of a release tag: the action
at any other commit runs the command of that commit. Dependabot's version updates for `github-actions` move a ref
`cli/v<version>` to the tag of a newer release.

The action is a JavaScript action. The runner runs it with its own Node.js 24, which runs the TypeScript of the command
as it is, and the action installs nothing and builds nothing. The later steps of the job find the same `PATH` and the
same `node` as before it, and the workspace gets no file. It needs no network beyond GitHub fetching the action. The
command needs Node.js <!-- facts:packages.cli_node_minimum_version -->24.18.0<!-- /facts --> or later, which GitHub's hosted runners have. An older runner, as a
self-hosted runner or one of GitHub Enterprise Server can be, brings an older Node.js 24: there the step ends with
status `2` and a line that names both versions and says that the runner is too old, and no file is checked. A Node.js
that strips no types, as a job can ask for with `NODE_OPTIONS=--no-experimental-strip-types`, ends the step with status
`2` and a line that says so. The action runs on Linux, macOS and Windows runners. What it runs is in
[`action.yml`](https://github.com/limaformat/lima/blob/main/actions/check/action.yml).

## What it follows, and where it differs

`lima check` selects files as yamllint does, uses the exit statuses of markdownlint-cli2, writes annotations as
yamllint's `github` format does, and names its rules by stable ids as ESLint does. Its action is a JavaScript action
that leaves the job's Node.js alone, as the actions of markdownlint-cli2, Vale and Biome are.

| Difference | What users gain | What it costs |
| --- | --- | --- |
| The format is `text` unless `--format` says otherwise. yamllint chooses its `github` format by itself when it runs in GitHub Actions. | The same command writes the same output on a desk and in CI. | A workflow passes `--format github`, as the action does. |
| Status `2` means an incomplete run and nothing else. yamllint also exits with 2 for a warning in its strict mode. | A pipeline tells a file that was not checked from a file with findings. | None. |
| Paths are literal, and no configuration or ignore file is read. markdownlint-cli2 takes glob patterns and both tools read configuration files. | One behaviour in every shell and on every system, with nothing to quote. | A run cannot exclude a file below a directory it names, or turn a rule off. |
| A walk passes a link by. yamllint checks a linked file that a walk finds. A path of the command line that is a link is followed by both. | A walk ends, and it checks nothing outside the tree that a path names. | A linked file or directory is checked by naming it, or under its own path. |
| The action has no input for the version: its ref names it. The actions of Vale and Biome take a `version`. | The `uses:` line is the one place that names a version, and the action runs the command that it was tested with. | A workflow moves to a new release by changing the ref. |
| The action runs the command from the source at its ref. markdownlint-cli2's action runs a bundle committed with it, and the actions of Vale and Biome download a release. | Nothing is built, fetched or installed for a run: the ref is all of it. | A runner whose Node.js is older than the minimum of the command cannot run it. |

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/cli/LICENSE). The bundle in `dist/` also holds the
Lima parser's tables of the key grammar, generated from the Unicode Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/cli/LICENSE-UNICODE)). Both files are in the package.
