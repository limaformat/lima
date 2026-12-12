/**
 * Reads the manifests of the packages, each with a parser of its format: JSON, Bun's TOML parser, and Go itself for
 * go.mod, which `go mod edit -json` prints as JSON. A changelog is read as its text. The facts and the release tag both
 * take a manifest from here, so that a file has one reader. Runs under Bun alone, and needs Go for go.mod.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { PackageSources } from './facts-lib.ts'

const goTimeoutMilliseconds = 60_000

const text = (file: string): string => readFileSync(file, 'utf8')

// Go prints what it reads from the file that is named, with the toolchain at hand: the go line of a module or of a
// workspace around the working directory selects no other one. It works without a workspace, so that a GOWORK of the
// environment which Go refuses, one that is no absolute path, does not stop it. Its message on a failure is part of
// the error.
const goModJson = (file: string): string => execFileSync('go', ['mod', 'edit', '-json', file], {
	encoding: 'utf8', timeout: goTimeoutMilliseconds, stdio: ['ignore', 'pipe', 'pipe'],
	env: { ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off' },
})

const json = (file: string): unknown => JSON.parse(text(file))
const toml = (file: string): unknown => Bun.TOML.parse(text(file))

/** What reads a manifest or a changelog, by the name of its file. */
const parsers = new Map<string, (file: string) => unknown>([
	['package.json', json],
	['pyproject.toml', toml],
	['Cargo.toml', toml],
	['go.mod', (file) => JSON.parse(goModJson(file))],
	['CHANGELOG.md', text],
])

/**
 * A manifest of the repository at a root as the parser of its format reads it, or a changelog as its text, by its path
 * from the root. A file that its parser does not read is an error that names the file and carries the parser's message.
 */
export const readManifest = (root: string, path: string): unknown => {
	const parse = parsers.get(basename(path))
	if (parse === undefined) throw new Error(`no parser reads ${path}`)
	try {
		return parse(join(root, path))
	} catch (error) {
		throw new Error(`could not read ${path}: ${error instanceof Error ? error.message : error}`)
	}
}

export const readPackageSources = (root: string): PackageSources => ({
	'js/package.json': readManifest(root, 'js/package.json'),
	'cli/package.json': readManifest(root, 'cli/package.json'),
	'python/pyproject.toml': readManifest(root, 'python/pyproject.toml'),
	'rust/Cargo.toml': readManifest(root, 'rust/Cargo.toml'),
	'go/go.mod': readManifest(root, 'go/go.mod'),
	'go/CHANGELOG.md': text(join(root, 'go/CHANGELOG.md')),
})
