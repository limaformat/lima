# Project instructions

## Source of truth

- This file is the single source of truth for shared project instructions.
- Do not duplicate shared rules in `CLAUDE.md`.
- Update this file when project-wide instructions change.

## Specifications

- `docs/lima-spec.md` specifies Lima 2.4, implemented in TypeScript, Python, Rust and Go.
- `docs/front-matter-fences.md` is a companion to `docs/lima-spec.md`, normative only for splitting a Markdown file
  at its front matter fences; the language specification does not depend on it. TypeScript, Python, Rust and Go
  implement it, and its cases are in `corpus/front-matter/`.
- `cli/` is `@limaformat/cli`, the command `lima check`, built on the TypeScript reader. `cli/README.md` says what it
  does, outside the language specification. Its Agent Skills profile follows the Agent Skills specification at the
  commit that `cli/src/skills.ts` names.
- `actions/check/` is the GitHub Action of `lima check`, which `cli/README.md` describes. At a ref it runs the checker
  from the source at that ref with the runner's Node.js, so a workflow uses it at the tag of a release,
  `cli/v<version>`, and it has no tag of its own. Its program is tested in `cli/test/`, and `action.yml` in
  `js/test/`.
- `docs/lima-core-1.0-spec.md` and `docs/lima-references-2.0-spec.md` are
  normative for the earlier Core and References implementations.
- `docs/lima-references-1.0-spec.md` is frozen; it is normative only for the
  frozen References 1.0 conformance corpus (`corpus/references/`). Its
  syntax is not a public API in any implementation.
- The specifications are self-contained as of their Final status, except
  where one cites a named external specification at a fixed version
  normatively, as `docs/lima-spec.md` cites YAML 1.2.2 for a folded body
  (§5.3 step 5). No design-history document is part of this repository — do
  not assume one exists or search for one.
- Do not modify specification files unless explicitly requested.
- Do not change language semantics merely to satisfy the current implementation.
- Distinguish implementation defects, corpus defects, and specification
  ambiguities.

## Principles

- **Look at how established tools solve it.** Before building a mechanism of your own, name the class of problem and
  how two or three leading tools of the same domain solve it; follow the proven pattern unless the difference is the
  point, and say which.
- **Every difference from the baseline earns its place.** The project names its baseline and keeps a table of where it
  differs, each row with what authors or users gain. A difference without a gain takes the baseline's behaviour.
- **A guarantee names its price.** Before a guarantee goes into the specification or the contract (a canonical form,
  an error instead of a fallback, linear work), say what it costs in speed, code and text, and measure it once it is
  built.
- **Order, precedence and state are written as procedures, and each has an independent reference from the first
  build on.** A rule is a procedure when it carries state across lines or tokens (containers, lazy continuation, block
  scalars, insertion modes), chooses between competing readings (precedence, flanking, the first rule that matches),
  or has steps whose order changes the output; a rule that one line or token decides alone is held by examples. For a
  format someone else defines, the reference is its executable authority (the yaml-test-suite, a browser), never a
  library or a rewrite by the same author. Otherwise it is a small implementation written from the specification
  alone, by another provider than the implementation's, sharing no code with it. A reference proves itself first:
  faults written by hand fail it, and its generator gives every distinction of the procedure a case that makes a
  wrong decision observable. It promises to read right what its generator produces, not every input: an input the
  generator cannot produce is no finding against it, and the reference needs no filter that refuses one.
- **When fixes keep growing in one place, the design is wrong.** A second round of findings in the same place, or a fix
  that only works around a cause (a compatibility promise kept by a workaround is one), means stop, step back, and
  prefer the redesign that deletes code.
- **Readable code before line count.** A budget cuts scope, never clarity.
- **The gate guards against mistakes, not against circumvention.** CI, developers and isolated runners use
  `./check.sh` to check the implementations, conformance, the command-line checker, the editors and generated facts
  without writing tracked files.
  It checks the test-file convention on the working tree, including ignored files and excluding `node_modules/`,
  `.git/` and the top-level `editors/`. CI and local development use the tool pins in `mise.toml`.
- **A comparison with the previous release accepts a change;** it is not kept as a permanent gate.
- **This repository is public and holds nothing private:** no names, paths or texts from outside it, from the material
  a task brings along, or from the sites that use it.
- **Every platform counts:** Linux, macOS and Windows. Tests do not rely on timing (no tight time limits, no waiting
  for file-system events) or on how a system spells a path.
- **Reviews are by a different provider than the author.**

## Development environment

- `mise.toml` pins Bun, Node.js, Go, Python and gitleaks for local development and CI; Go at the newest patch of the
  minimum in `go/go.mod`, Python at an exact patch of the minimum in `python/pyproject.toml`. The minimum Node.js
  version in `js/package.json` matches the pin in `mise.toml`. CI runs `./check.sh` at that version on Linux, macOS and
  Windows (in Git Bash) with the minimum Python, then the Python checks (`scripts/check-python.sh`) with the newest
  Python and the Go checks (`scripts/check-go.sh`) with the newest Go, both pinned in the workflow, and builds and checks the Python sdist and wheel as a release does. The extra Linux
  job overrides only Node.js to test the newest version. A further job uses the action of the command-line checker on
  the three systems, from the checkout, with no tool set up.
- Use Bun as the package manager, the runtime for repository scripts, and one of the two test runners.
- In `js/`, `corpus/runner/`, `compat/` and `cli/`, use `node:test` and `node:assert/strict` in
  `<package>/test/**/*.test.ts`. The gate reports dot-prefixed test files, test files in dot directories, and
  directory symlinks under the test roots. Run `bun run test` for Bun and `bun run test:node` for Node.
- In `python/`, use pytest in `python/tests/test_*.py` and run `python -m pytest`. In `go/`, use the `testing`
  package in `go/**/*_test.go` and run `go test ./...`. Implementations other than TypeScript run the conformance
  corpus through a probe program (`corpus/lima-2/protocol.md`).
- Run relevant tests after every meaningful change.

## Git

- Do not create commits unless explicitly requested.
- Do not discard unrelated local changes.
- Keep changes focused on the assigned task.
- Do not weaken or remove tests merely to make the test suite pass.

## Agent workflow

- An agent works on a branch in an isolated environment; the human merges and pushes.
- A review is by a different provider than the author, against the specifications; the reviewer reports findings and
  does not fix them without the human maintainer's word.
