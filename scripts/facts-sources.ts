/**
 * Reads the files that state the facts of the packages, each with a parser of its format: JSON, Bun's TOML parser,
 * and Go itself for go.mod, which `go mod edit -json` prints as JSON. Runs under Bun alone, and needs Go.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PackageSources } from './facts-lib.ts'

const goTimeoutMilliseconds = 60_000

export const readPackageSources = (root: string): PackageSources => {
	const read = (path: string): string => readFileSync(join(root, path), 'utf8')
	const parsed = (path: keyof PackageSources, parse: (path: string) => unknown): unknown => {
		try {
			return parse(path)
		} catch (error) {
			throw new Error(`could not read ${path}: ${error instanceof Error ? error.message : error}`)
		}
	}
	// Go prints what it reads from the file that is named, with the toolchain at hand: the go line of a module or of a
	// workspace around the working directory selects no other one. Its message on a failure is part of the error.
	const goModJson = (path: string): string => execFileSync('go', ['mod', 'edit', '-json', join(root, path)], {
		encoding: 'utf8', timeout: goTimeoutMilliseconds, stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off' },
	})
	return {
		'js/package.json': parsed('js/package.json', (path) => JSON.parse(read(path))),
		'python/pyproject.toml': parsed('python/pyproject.toml', (path) => Bun.TOML.parse(read(path))),
		'rust/Cargo.toml': parsed('rust/Cargo.toml', (path) => Bun.TOML.parse(read(path))),
		'go/go.mod': parsed('go/go.mod', (path) => JSON.parse(goModJson(path))),
		'go/CHANGELOG.md': read('go/CHANGELOG.md'),
	}
}
