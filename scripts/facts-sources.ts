/**
 * Reads the manifests of the packages, each with a parser of its format: JSON, Bun's TOML parser, and Go itself for
 * go.mod, which `go mod edit -json` prints as JSON. The facts and the release tag both take a manifest from here, so
 * that a file has one reader. Runs under Bun alone, and needs Go for go.mod.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { PackageSources } from './facts-lib.ts'

// The JS typecheck reads this file through release-tag.ts with the types of Node alone, so it is told the one
// function of Bun that is called here.
declare const Bun: { TOML: { parse(text: string): unknown } }

const goTimeoutMilliseconds = 60_000

const text = (file: string): string => readFileSync(file, 'utf8')

// Go prints what it reads from the file that is named, with the toolchain at hand: the go line of a module or of a
// workspace around the working directory selects no other one. Its message on a failure is part of the error.
const goModJson = (file: string): string => execFileSync('go', ['mod', 'edit', '-json', file], {
	encoding: 'utf8', timeout: goTimeoutMilliseconds, stdio: ['ignore', 'pipe', 'pipe'],
	env: { ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off' },
})

/** What reads a manifest, by the name of its file. */
const parsers = new Map<string, (file: string) => unknown>([
	['package.json', (file) => JSON.parse(text(file))],
	['pyproject.toml', (file) => Bun.TOML.parse(text(file))],
	['Cargo.toml', (file) => Bun.TOML.parse(text(file))],
	['go.mod', (file) => JSON.parse(goModJson(file))],
])

/**
 * A manifest of the repository at a root as the parser of its format reads it, by its path from the root. A file
 * that its parser does not read is an error that names the file and carries the parser's message.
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
	'python/pyproject.toml': readManifest(root, 'python/pyproject.toml'),
	'rust/Cargo.toml': readManifest(root, 'rust/Cargo.toml'),
	'go/go.mod': readManifest(root, 'go/go.mod'),
	'go/CHANGELOG.md': text(join(root, 'go/CHANGELOG.md')),
})
