# lima check

`lima check` reads the front matter of Markdown files as [Lima](https://github.com/limaformat/lima#readme) reads it
and reports, with the file, the line, the column and a hint, what Lima rejects and what Lima reads differently from
what the author likely meant. The default reader is YAML for both checking and fixing. Use `--reader lima --fix`
when moving to Lima and `--reader lima` for later checks. Skill files always use YAML.

```sh
npx @limaformat/cli check docs
```

The package provides the command `lima`. It runs on Node.js <!-- facts:packages.cli_node_minimum_version -->24.18.0<!-- /facts --> or later and on Bun. It bundles
the Lima reader and the `yaml` parser, so the command needs no npm dependencies at runtime. It has no programmatic API.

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
  --exclude <path>           Leave out a file, or a directory and all that is
                             under it. The path is literal, and the option
                             can be repeated
  --format text|github|json  How the findings are written (default: text)
  --reader yaml|lima         Who reads the front matter (default: yaml)
  --profile skills|none      Check every file as an Agent Skills SKILL.md, or
                             none (default: each file named SKILL.md)
  --fix                      Write the fixes, then report what remains
  --diff                     Show the fixes as a unified diff, write nothing
  --fail-on-warnings         Exit with status 1 on a warning too
  -h, --help                 Show this help
  --version                  Show the version

Check, --diff and --fix use the same reader for each file. To migrate a
page to Lima, use --reader lima --fix. A SKILL.md always uses YAML, even
with --profile none. --profile skills also uses YAML for every file and
cannot be combined with --reader lima. By default, skills are protected
from edits. --diff ignores --format and --fail-on-warnings.

Exit status:
  0  Check or --fix: no remaining error (or warning with --fail-on-warnings)
     --diff: no file would change
  1  Check or --fix: a remaining error, or a warning with --fail-on-warnings
     --diff: a file would change
  2  Incomplete run, including wrong usage or a read or write failure
```

## Preview and apply fixes

```sh
lima check --reader lima --diff docs
lima check --reader lima --fix docs
```

`--diff` shows the fixes as a unified diff and writes nothing. `--fix` writes the same edits and reports the findings
a fresh check with the same reader and profile would report. Both use the reader selected for each file.
Six forms have a fix for Lima:

| Form | Fix |
| --- | --- |
| A folded block scalar, `>` or `>-` | A literal `\|` or `\|-`, with `^^` at the start of each joined line |
| A date-time with a space and a zone, `2024-01-01 10:00:00 +0100` | `2024-01-01T10:00:00+01:00` |
| A pair in a flow sequence, `[part: one]` | `[{part: one}]` |
| A quoted value of an entry or a sequence item that closes on a later line | One quoted line for a wrapped sentence. A literal block for a multiline mapping value when its lines fit, otherwise double quotes with `\n` |
| A `yaml-shared-scalar` (Lima §6), which YAML readers read alike and Lima spells otherwise: `True`, `FALSE`, `Null`, `+3`, `+1.5`, `1.`, `0x10` | Lima's spelling of the value that was read: `true`, `false`, `null`, `3`, `1.5`, `1.0`, `16`. A number keeps its digits |
| A plain key candidate (Lima §3 step 4), a key of a mapping that YAML reads as a plain scalar: `long name`, `seo.title`, `/docs/a/` | The key in double quotes, `"long name"`, in a block entry, a later member of a sequence item, an inline mapping or a pair |

The first key of a sequence item has no fix. In `- Step one: Preheat` YAML reads a mapping, and so does Lima with a
warning, but a sentence with a colon is as likely: the hint names both ways, quotes around the key for the mapping
or around the whole item for a string, and the author chooses. A pair takes its braces whatever its key and its
value take, in the same pass: `[two words: True]` becomes `[{"two words": true}]`. `[a: 1.]` becomes `[{a: 1.0}]`,
where `lint/float-spelling` warns as at every `1.0`. `[a: +1.50]` becomes `[{a: +1.50}]` and its value keeps its
findings: the checker never quotes a value, which would make it a string.

A number keeps the digits it has, so that a YAML reader still reads the type and the zero it read: the fix removes
a plus sign, writes a zero after a point at the end, and writes a hexadecimal integer in decimal. `+0.0000001`
becomes `0.0000001`, not the shorter `1e-7`, which is text for a YAML 1.1 reader, and `-0.` becomes `-0.0`.

Quoted values interpolate references as text. For a multiline mapping value the fixer uses the canonical writer's
literal-body rules. A line starting with `^^`, a trailing comment or a sequence item needs the one-line spelling,
and so does a value whose block would have more than twice the UTF-8 bytes of the quoted value, from its opening
quote to its closing one, without the spaces or tabs that follow it: every line of a block repeats the indentation
of its key.
If reading the block back would take in an indented comment or turn an escape into an active reference, the fixer
tries the one-line quote and reads it back too.

On one line a double-quoted value keeps the author's escapes, including a refused escape such as `\q` and its
warning. A single-quoted value keeps its quotes unless it needs double quotes to write a line break as `\n`.

For files read by YAML, the checker can apply both quoted-value fixes, the pair fix, the scalar fix and the key fix.
It also converts a folded block when the literal needs no `^^` joins. YAML reads those markers as text.
With `--reader yaml`, the checker writes a date fix for `Z` or any offset with a colon when the fix passes verification.
These edits preserve the value under the YAML 1.2 core schema with the YAML 1.1 timestamp type.
A date-time with a compact offset such as `+0800` stays as written for YAML. YAML reads it as text
and reads a timestamp once the offset is written `+08:00`. Lima reads both spellings as the same instant.
Use `--reader lima --fix` to apply the joining folded fix and the compact-offset date fix when moving to Lima.

**Every fix keeps the value.** The checker selects fixes that can keep the value for the file's reader. Before a
selected fix is shown or written, the checker reads the edited front matter again and requires the same Lima
value: key order, scalar kinds and exact values, and where the document uses references, the same
references at the same places of each text and the value with them evaluated. The Core warnings that no fix ends
must remain too, each at the place where the edits leave it; a reference is compared by its position in the decoded
string, so the line and column of a References finding can move, as in a value that becomes a block. A fix edits
the text of its own form alone, which the tests of the six fixes hold, not the read-back; comments, fences, the byte
order mark and the Markdown body keep their bytes. A form without a verified fix keeps its finding.
This includes a date-time without a zone or with a nonzero fraction of a second, a folded body that no literal body
reproduces, and a quoted value whose lines would join into a reference opener (a line ending in `$\` followed by one
starting with `{`) or into a complete escape (a line ending in `\x4\` followed by one starting with `1`). Such a
value keeps its lines also where the joined text would evaluate to the same value today.
It also includes a scalar that stays text, such as `007`, `.inf` or a number outside Lima's range
(`0x20000000000000`), a float such as `+1.50`, where
`lint/float-spelling` warns that a number does not keep the digits and the author decides, a boolean or number whose
spelling a reference inserts into text (`"is ${flag}"` would read `is true` where it read `is True`), and a key that
is typed (`0x10: x`), has wide whitespace at an edge, or would be longer in quotes, with the padding before its
colon, than the 1024 characters that YAML allows a key on one line, counted in UTF-16 code units as the `yaml`
parser counts them. After `1.` is fixed, `lint/float-spelling` warns at the `1.0` as at every `1.0`.
A form under an earlier occurrence of a repeated key keeps its finding. If a References error blocks the check, the
checker names that error and its line on standard error. A partial reference `$(name)` blocks in the same way,
because the checker has no partials: no read-back shows what a reference would insert once the partial is supplied.
In a document with one, a date-time, a boolean and a number keep their spelling and their finding. A null is fixed
there too, since it inserts nothing in either spelling.

**A budget bounds the checking.** Each document has a fixed number of verification reads. For an individual value,
trying a block that Core refuses costs one extra read before the one-line fix. If Core accepts the block and
References refuses it, both readings count. A page with many such values can spend its budget. The checker reports
how many forms admitted by the reader are still unchecked on standard error. Each further `--fix` run gets a fresh budget and continues
where the last one stopped.

**Skills are protected from edits by default.** Agents read skills as YAML. A file whose real or selected name is
`SKILL.md`, in any letter case, gets no edit by default, and with `--profile skills` no file does. `--profile none`
allows YAML-preserving edits to a file named `SKILL.md` even in a run with `--reader lima`. The checker
cannot see a `SKILL.md` name the run neither selects nor resolves, such as a hard link elsewhere or a symbolic link
that a directory walk passes over.

**`--fix` writes into the file itself,** so hard links see the change. Before writing, it reads the file again
through the open handle and writes only if nothing changed. A write that fails midway can leave the file partly
written; the run says so and is incomplete. When a run selects a skill and another hard link to the same file,
both paths use YAML for checking, previewing and fixing, including with `--profile none`. A protected skill also
protects its selected hard links from edits.

Use one of `--diff` and `--fix` per run. With `--diff`, the exit status says whether a file would change.

## Which files are checked

A path that names a file is checked whatever its extension. A path that names a directory is walked recursively for
files whose names end in `.md`, `.markdown` or `.mdx`, in any case of these letters. The walk enters hidden
directories, so that `.github/skills/` is checked, and passes by directories named `.git` and `node_modules`. No
ignore file is read and no pattern is expanded: a shell expands `docs/*.md` before `lima` sees it, and a path that
names no file or directory is a usage error.

A path of the command line goes to the operating system as it was typed, and the system resolves its `..`, a
separator at its end and its links. A path that is a link, or that leads through one, is the file or the directory
that the link leads to, and `page.md/` names nothing where `page.md` is a file. A walk does not follow a link that
it finds, a symbolic link or a junction: it ends, and it stays in the tree that a path names. This is one of two
differences from yamllint in which files are selected: yamllint checks a linked file that a walk finds. The other is
how a path is excluded, below.

A file is checked once, whatever paths reach it. It is known by its real path: where it is, without a link on the
way and in the spelling of the file system. A link and the file that it leads to are one file, and so are
`demo/SKILL.md` and `DEMO/SKILL.MD` where both resolve to one real path. The output names each file by the path that
led to it, from the working directory, and orders the files by these paths with `/`, by code units. Of several paths
to one file, the first in that order names it. Where a `..` follows a link, the spelling of a path leads elsewhere
than the system does, and the file is named by where it is. A path of the command line that the system cannot
resolve, or that leads to a path that is not Unicode text, is named from the working directory where none of its
parts is `..`, and otherwise as it was typed. On Windows, no path leads from the working directory to a file on
another volume, and the file is named by its absolute path.

`--exclude <path>`, or `--exclude=<path>`, leaves a path out of the run: a file, or a directory with all that is
under it. The option stands before `--` and can be given more than once. An excluded path is literal, as a path to
check is. No pattern is expanded, and no ignore file is read, `.gitignore` included.

A walk does not enter an excluded directory and never reads it. A path of the command line that is an excluded path,
or is under one, is left out without a line anywhere: a pre-commit hook names every file of a commit. A path is under
another by whole parts: `content/drafts` leaves out neither `content/drafts-old` nor `content/drafts.md`.

An excluded path is known in two ways. One is its spelling: the absolute path from the working directory, with `.`
and `..` taken out as text. The other is its real path, which the system resolves as it resolves a path to check,
links included. A path of the command line is compared by its spelling first. Where its spelling lies at or under an
excluded path, the path is not looked at, so it is not said to name nothing: `page.md/child.md` is left out with an
excluded file `page.md`. Any other path is resolved as always, and is left out where its real path lies at or under
an excluded path. So a link into an excluded directory is left out. Nothing folds case: a path is compared as the
system resolves it.

An excluded path that names no entry leaves out nothing. It has one line on standard error and changes no
exit status: a typing error shows, and a directory that is gone breaks no run. A usage error is all that its run
says, so such a run has no line for the path. An excluded path that the system refuses for another reason, or that
leads to a path that is not Unicode text, is known by its spelling alone, and nothing is said of it. An excluded entry
that is neither a file nor a directory, as a FIFO is, is left out without a line, as any excluded entry is.

Exclusion has limits. A path is judged by its spelling and by where it ends, not by the links that it passes through
on the way. A link from outside into an excluded directory that cannot be resolved is reported as a path that cannot
be checked. `--exclude link/..` can leave out two directories: the one that its spelling names and the one that the
system finds. A second name of a file, a hard link, is another path, and it is checked. When a path names such a file
directly, the checker uses its directory's real path and its final name as typed, so two spellings of that name are
two paths on a file system that ignores case. On Linux, a bind mount shows a directory at a second path, and an
excluded path leaves it out at its own path only. A Linux volume that knows no case resolves a path in the case that
was typed. There, an excluded path holds for a walk only in the case in which the walk reaches it: the walked path as
it was typed, then the names as they are stored.

A run that checks no file says so in one line on standard error: every file was excluded, or its paths lead to no
Markdown file. Its exit status is what it would be without the line.

A file is checked only when its path is Unicode text. On Linux and macOS a name is bytes, which must be valid UTF-8.
On Windows a name is UTF-16, which must be well-formed: no surrogate stands alone in it. Any other path is reported
on standard error with its bytes, or on Windows with its code units, and skipped, and the run is incomplete: no text
names such a file, and the text that stands for it can name another. The rule holds in two places: for the real path
that a path of the command line leads to, and for the name of a Markdown file or of a directory that a walk finds.
It cannot hold for a path of the command line as it is typed. Node.js decodes the arguments before the program sees
them, so an argument that is not text arrives as other text, which names nothing or names another file. The same
goes for a name on Windows wherever the runtime gives the program other text for a lone surrogate.

A file is read as UTF-8, and a byte order mark at its start counts as the first character of the first line. The initial check
reads to the end of the file or to one byte beyond 128 MiB. The run is incomplete for a file that is not UTF-8,
that is larger than 128 MiB or that cannot be read, and for a directory that cannot be read. What could not be
checked is written to standard error once the files are selected, in the order of the paths. A path has one line
there. More than one step can fail for it, and which do depends on the system: of its reasons, the line has the
first by code units. Before these lines stand those of the excluded paths that name nothing, in the order of the
options, and after them the line of a run that checked no file.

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
| `lint/yaml-refused-plain` | warning | Plain text in a block value or item that YAML refuses. |
| `lint/caret-join` | warning | A line in a literal block that begins with Lima's `^^` join marker. |
| `lint/typed-key` | warning | An unquoted key that Lima reads as text and YAML gives another type. |
| `yaml/syntax` | error | An error reported by the YAML parser, or an alias without an earlier anchor of its name, under the YAML reader. |
| `skills/…` | error, or warning | The [Agent Skills profile](#agent-skills-profile). |

A finding has the line of the file and the column in Unicode code points, both from 1. A condition of a whole
document, such as its size limit, has a line and no column. The findings of a file come in this order: those of Core
as the reader delivers them, then the lint rules in table order, then the YAML parser's errors in parser order and
unresolved aliases in document order, then the profile. A rule id is stable across releases.

Warnings are advisory. They are written, and the exit status stays 0 unless `--fail-on-warnings` is given.

### Reader

`--reader yaml` is the default. It checks for `lint/yaml-refused-plain`, `lint/caret-join` and `lint/typed-key`.
It also asks Eemeli Aro's `yaml` parser to read the front matter as one YAML 1.2 document. Each parser error, including
a duplicate key, is reported as `yaml/syntax`. The check also reports aliases without an earlier anchor of the same
name. Parser warnings are omitted. The same text can receive a Lima warning and a `yaml/syntax` error. The YAML
syntax check runs up to and including Lima's document byte limit (`DOCUMENT_BYTES`, 65,536 bytes).

The parser compares keys by their JavaScript value. It reports `1` and `1.0` as duplicate keys, and it does the same
for distinct integers above `2^53` that round to the same number. YAML 1.2.2 distinguishes those keys. js-yaml also
reports those duplicates.

Use `--reader lima` for files read only by Lima. The file's reader decides which fixes can be previewed or written
as well as which compatibility warnings and hints are reported. Both settings report Core diagnostics,
`lint/float-spelling` and any Agent Skills findings. Files named `SKILL.md` always use YAML, including with
`--profile none`. `--profile skills` requires YAML for every file and `--profile skills --reader lima` is a usage error.

In YAML mode the CLI adapts hints for folded blocks, unsupported block-scalar headers and compact-offset dates whose
Core hint suggests a colon. Other Core hints can suggest a Lima spelling that YAML reads differently, such as adding
a zone to a date-time or putting continued text in a literal block that keeps the line break.

### `lint/float-spelling`

Lima reads `version: 1.10` as the number 1.1, as YAML does, and whoever takes the number never sees the last zero.
The rule warns once at each float of the value

- whose fractional part is written with a `0` at its end: `1.0`, `1.10`, `2.50`, `1.20e3`, or
- whose decimal is not the one its number has: `1.0000000000000001` is the number 1.

Another notation of the same decimal is fine: `0.5`, `.5`, `1e03`. A float of YAML that Lima reads with a warning is
read by the same rule: `+1.50` gets this warning too, and `+1.5` and `1.` do not. A quoted string, a key, a comment
and the text of a block scalar are no floats. The rule knows no field names, so it also warns of a price such as `2.50`, where the
number is what is meant: quote a value only if its spelling matters.

### `lint/yaml-refused-plain`

For files read by YAML, the checker warns once at each unquoted block value or sequence item that Lima reads as text
without a diagnostic and YAML 1.2.2 refuses, such as `title: @home` or `title: part: one`. It checks printable
characters (§5.1, production 1), which characters can start a plain scalar (§7.3.3, production 126), a colon
followed by space, tab or line end (production 130), and malformed block scalar headers (§8.1.1, production 162).
Lima already ends a plain value at a comment boundary. In `a: b: x`, Lima reads `a` as the key and the checker
marks the value `b: x`. Flow members and a tab between a sequence dash and a key are outside this rule. Quote the
text so both readers accept it, as in `title: "@home"`. Use double quotes and escapes for non-printable characters.

### `lint/caret-join`

In a literal block (`|` or `|-`), Lima treats `^^` at the start of a dedented line as a join. YAML keeps the
carets and the line break. For files read by YAML, the checker warns once at each line that starts with the marker
after removing the block's indentation. A folded fix can introduce those joins in files read by Lima. Use a quoted
value if both readers need to see the same text.

### `lint/typed-key`

For files read by YAML, the checker warns at unquoted `true`, `false`, `null` and decimal integers from `0` to
`9007199254740991` without a leading zero. Lima reads these keys as text. The YAML 1.2 core schema gives the keys
boolean, null and integer types, which a reader using that schema and typed mappings can preserve. A JavaScript
object uses string keys. Lima already reports other typed key spellings such as `007`,
`True` and `1.5`. YAML 1.2 reads `yes`, `no`, `on` and `off` as text. Quote a key such as `"2024"` to keep
its text in both readers.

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
| `0` | Check or `--fix` completed without a remaining error (or warning with `--fail-on-warnings`). With `--diff`, no file would change. |
| `1` | Check or `--fix` found a remaining error, or a warning with `--fail-on-warnings`. With `--diff`, at least one file would change, regardless of remaining findings. |
| `2` | The check is incomplete: a wrong command line, a path that names nothing, a file that could not be read, decoded or replaced, or output that could not be written, to a full disk or to a pipe that its reader has closed. It takes precedence over `1`. |

An excluded path that names nothing and a run that checks no file each have a line on standard error and no status
of their own ([Which files are checked](#which-files-are-checked)).

## GitHub Actions

The action checks the repository of a workflow, and GitHub shows each finding as an annotation at its line.

```yaml
- uses: limaformat/lima/actions/check@cli/v2.5.0
```

It runs after the step that checks the repository out, and runs `lima check --format github` in the workspace of the
job, where a relative path starts. The step ends with the [exit status](#exit-status) of the command: an error fails
it, and a warning does not unless `fail-on-warnings` says so. What keeps the command from running ends the step with
status `2`.

```yaml
- uses: limaformat/lima/actions/check@cli/v2.5.0
  with:
    paths: |
      docs
      README.md
    exclude: |
      docs/drafts
    fail-on-warnings: true
```

| Input | Default | Meaning |
| --- | --- | --- |
| `paths` | The workspace | The files and directories to check, one on each line. A line is one path as it is written, whatever it holds: nothing splits it, expands it or reads it as an option. |
| `exclude` | Nothing | The files and directories to leave out, one on each line, as [`--exclude`](#which-files-are-checked) takes them. A line is one path as it is written, as a line of `paths` is: the command gets it as one argument `--exclude=<line>`. |
| `reader` | `yaml` | `yaml` or `lima`, as [`--reader`](#reader) takes them. Skills use YAML. `profile: skills` requires `yaml`. |
| `profile` | Each file named `SKILL.md` | `skills` or `none`, as [`--profile`](#agent-skills-profile) takes them. |
| `fail-on-warnings` | `false` | `true` fails the step for a warning too. |

| Output | Meaning |
| --- | --- |
| `exit-status` | The [exit status](#exit-status) of the command, by which a later step tells findings that fail the step, `1`, from an incomplete check, `2`. It is empty where the command did not run, as on a runner that is too old. |

The ref names the version. GitHub fetches the action with the whole repository at that ref, and the action runs the
command from the source there: at the tag `cli/v2.5.0`, the command of that release, so the action and the command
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

## pre-commit

The [pre-commit](https://pre-commit.com) hook checks the Markdown files of a commit.

```yaml
repos:
  - repo: https://github.com/limaformat/lima-pre-commit
    rev: v2.5.0
    hooks:
      - id: lima-check
```

pre-commit hands the hook the staged files whose names end in `.md`, `.markdown` or `.mdx`, in any case of these
letters, as a walk takes them, and the hook runs `lima check -- <file>...` at the root of the repository. Each file
is a path of the command line, and no directory is walked: a file that is not staged is not checked, whatever it
holds. After `--`, a name that starts with a hyphen is a path. The commit fails for an error and for a check that is
incomplete, by the [exit status](#exit-status) of the command, and a warning does not fail it. pre-commit shows what
a hook writes where the hook fails, so the warnings of a commit that passes show only with `verbose: true`.

```yaml
      - id: lima-check
        args: ['--fail-on-warnings', '--exclude=content/drafts', '--']
```

The `args` of a configuration replace those of the hook, so they end with `--` as the hook's do. An excluded path
that is relative starts at the root of the repository, where pre-commit runs the hook. An excluded directory holds
for a staged file in it, which pre-commit names as it names every other: the file is left out, and the hook, the
action and a run by hand leave out the same paths.

The hook has a repository of its own, [limaformat/lima-pre-commit](https://github.com/limaformat/lima-pre-commit),
whose tags are the versions of the command: at `v<version>` it installs `@limaformat/cli@<version>`, and
`pre-commit autoupdate` moves `rev` to the newest release. In this repository, whose tags name several packages, it
would move `rev` to the tag of another package. pre-commit installs the command from npm into an environment of
its own, with Node.js <!-- facts:packages.cli_node_minimum_version -->24.18.0<!-- /facts -->, the minimum of the command, and leaves the Node.js of the machine alone. The hook needs
pre-commit 4.7.0 or later: its repository holds no package of its own, and pre-commit has not always installed a
hook of Node.js from its `additional_dependencies` alone.

## What it follows, and where it differs

`lima check` selects files as yamllint does, uses the exit statuses of markdownlint-cli2, writes annotations as
yamllint's `github` format does, and names its rules by stable ids as ESLint does. It excludes under the option name
of Ruff, leaves out an excluded file that a path names without a word, as yamllint does with a file that it ignores,
and says of a run that it checked no file, as Ruff does. `--reader` names who reads the files, as Ruff's
`--target-version` names the Python version and ShellCheck's `--shell` names the interpreter. Its action is a
JavaScript action that leaves the job's Node.js alone, as the actions of markdownlint-cli2, Vale and Biome are.
Its pre-commit hook has a repository of its own, whose tags are the versions of the command, as the hook of Ruff has.

| Difference | What users gain | What it costs |
| --- | --- | --- |
| The format is `text` unless `--format` says otherwise. yamllint chooses its `github` format by itself when it runs in GitHub Actions. | The same command writes the same output on a desk and in CI. | A workflow passes `--format github`, as the action does. |
| Status `2` means an incomplete run and nothing else. yamllint also exits with 2 for a warning in its strict mode. | A pipeline tells a file that was not checked from a file with findings. | None. |
| Paths are literal, and no configuration or ignore file is read. markdownlint-cli2 takes glob patterns and both tools read configuration files. | One behaviour in every shell and on every system, with nothing to quote. | A run cannot turn a rule off by id. `--reader` selects the reader for findings and fixes. |
| A skill uses YAML whatever `--reader` says. ShellCheck's `--shell` overrides the file's shell. | The checker follows the YAML reader that agents use for skills. | A skill can receive only YAML-preserving fixes, and `--profile skills` requires the YAML reader. |
| An excluded path is literal too, and it is an option of the command line. yamllint ignores by patterns in its configuration, written as those of a `.gitignore`, and Ruff's `--exclude` takes glob patterns. | A path that names nothing can be told and is said, and a link leads to the same excluded entry, as another case of a name does where the system resolves it. | Each excluded directory is named: no pattern leaves out every `drafts`. |
| An excluded directory always holds for a file in it that a path names. Ruff checks such a file unless `--force-exclude` is given, and ESLint warns of each. | A hook that names every file of a commit and a walk in CI leave out the same files where no path, excluded or checked, is a link or leads through one, and a commit has no line for a file that is left out. | An excluded file is checked only by a run without its `--exclude`. |
| A walk passes a link by. yamllint checks a linked file that a walk finds. A path of the command line that is a link is followed by both. | A walk ends, and it checks nothing outside the tree that a path names. | A linked file or directory is checked by naming it, or under its own path. |
| The action has no input for the version: its ref names it. The actions of Vale and Biome take a `version`. | The `uses:` line is the one place that names a version, and the action runs the command that it was tested with. | A workflow moves to a new release by changing the ref. |
| The action runs the command from the source at its ref. markdownlint-cli2's action runs a bundle committed with it, and the actions of Vale and Biome download a release. | Nothing is built, fetched or installed for a run: the ref is all of it. | A runner whose Node.js is older than the minimum of the command cannot run it. |
| The repository of the pre-commit hook holds the hook alone, and pre-commit installs the published command by the hook's `additional_dependencies`. The mirror of Prettier's hook held a placeholder package beside them. | The mirror has no package and no version of its own to keep in step with the command, and the hook runs the package that npm has. | The hook needs pre-commit 4.7.0 or later. |

## License

ISC — see [LICENSE](https://github.com/limaformat/lima/blob/main/cli/LICENSE). The bundle in `dist/` also holds the
Lima parser's tables of the key grammar, generated from the Unicode Character Database under the Unicode License v3
([LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/cli/LICENSE-UNICODE)) and the `yaml` parser under its
own ISC license ([THIRD-PARTY-NOTICES.txt](https://github.com/limaformat/lima/blob/main/cli/THIRD-PARTY-NOTICES.txt)).
