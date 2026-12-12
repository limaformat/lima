#!/usr/bin/env bun
/**
 * What a release tag releases. The version job of every release workflow (.github/workflows/release*.yml) runs this
 * before anything else, and every later job goes by what it prints.
 *
 *   bun scripts/release-tag.ts <tag> [<workflow file>]
 *
 * A tag is the prefix of one package followed by that package's version, as its manifest states it: v<version>,
 * lsp/v<version>, cli/v<version>, python/v<version>, rust/v<version> or go/v<version>. A Go module states no version,
 * so the tag supplies it and go/go.mod must name the module path of the tag's major version. The latest release of the
 * package's CHANGELOG.md, its first level-2 heading other than Unreleased, must be that version with its date:
 * ## [<version>] — <YYYY-MM-DD>, or ## <version> — <YYYY-MM-DD> in that of the language server. So a tag of a release
 * older than the newest one, a backport, releases nothing.
 *
 * Prints the outputs of the version job, one name=value line each. Any other tag, a version that is not written in
 * its canonical form, a tag that differs from its manifest and a release that its changelog does not date as the
 * latest end with exit status 1 and the reason on standard error. So does a tag of a package that the named workflow
 * file does not release: each registry accepts one workflow file, and a workflow publishes to its own registry alone.
 *
 * release-tag-lib.ts is the code of these rules and reads no file. This program reads a manifest with the parser of
 * its format (facts-sources.ts): JSON, TOML, and Go itself for go.mod, and a changelog as its text. So it runs under
 * Bun, and a tag of the Go module needs Go.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readManifest } from './facts-sources.ts'
import { outputLines, releaseOf } from './release-tag-lib.ts'

const [tag, workflow, ...more] = process.argv.slice(2)
if (tag === undefined || more.length > 0) {
	console.error('usage: bun scripts/release-tag.ts <tag> [<workflow file>]')
	process.exit(2)
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
try {
	console.log(outputLines(releaseOf(tag, (path) => readManifest(root, path), workflow)).join('\n'))
} catch (error) {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
}
