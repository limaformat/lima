#!/usr/bin/env bun
/**
 * What a release tag releases. The version job of every release workflow (.github/workflows/release*.yml) runs this
 * before anything else, and every later job goes by what it prints.
 *
 *   bun scripts/release-tag.ts <tag> [<workflow file>]
 *
 * A tag is the prefix of one package followed by that package's version, as its manifest states it: v<version>,
 * lsp/v<version>, python/v<version>, rust/v<version> or go/v<version>. A Go module states no version, so the tag
 * supplies it and go/go.mod must name the module path of the tag's major version.
 *
 * Prints the outputs of the version job, one name=value line each. Any other tag, a version that is not written in
 * its canonical form and a tag that differs from its manifest end with exit status 1 and the reason on standard error.
 * So does a tag of a package that the named workflow file does not release: each registry accepts one workflow file,
 * and a workflow publishes to its own registry alone.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where a package is published, which decides how its version is stated and written. */
export type Kind = 'npm' | 'python' | 'rust' | 'go'

export interface Package {
	/** The tag without its version. */
	prefix: string
	kind: Kind
	/** The file in .github/workflows that releases the package. A registry has one, which its trusted publisher names. */
	workflow: string
	directory: string
	/** The name its registry knows the package by. For Go, the module path before the suffix of a major version. */
	name: string
	/** The title of the GitHub release, before the version. */
	title: string
	/** Whether a release is the repository's latest one. Only a release of the Lima package is. */
	latest: boolean
}

export const PACKAGES: readonly Package[] = [
	{ prefix: 'v', kind: 'npm', workflow: 'release.yml', directory: 'js', name: '@limaformat/lima', title: 'Lima', latest: true },
	{ prefix: 'lsp/v', kind: 'npm', workflow: 'release.yml', directory: 'editors/lsp', name: '@limaformat/lima-language-server', title: 'Lima language server', latest: false },
	{ prefix: 'python/v', kind: 'python', workflow: 'release-python.yml', directory: 'python', name: 'limaformat', title: 'Lima for Python', latest: false },
	{ prefix: 'rust/v', kind: 'rust', workflow: 'release-rust.yml', directory: 'rust', name: 'lima', title: 'Lima for Rust', latest: false },
	{ prefix: 'go/v', kind: 'go', workflow: 'release-go.yml', directory: 'go', name: 'github.com/limaformat/lima/go', title: 'Lima for Go', latest: false },
]

/** The outputs of the version job. */
export interface Release {
	directory: string
	name: string
	title: string
	latest: boolean
	version: string
	prerelease: boolean
}

/** The text of a file of the repository, by its path from the root. */
export type ReadFile = (path: string) => string

// A number has no leading zero and at most 15 digits, which npm reads exactly. The other packages keep that bound.
const NUMBER = '(?:0|[1-9][0-9]{0,14})'
const IDENTIFIER = `(?:${NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`
const THREE_NUMBERS = `(${NUMBER})\\.${NUMBER}\\.${NUMBER}`

interface VersionForm {
	/** The first group is the major version. The second is the pre-release part, where the version has one. */
	pattern: RegExp
	description: string
}

// A canonical version of semver.org without build metadata, which npm drops: three numbers, then an optional
// -<prerelease> of identifiers between dots.
const SEMANTIC: VersionForm = {
	pattern: new RegExp(`^${THREE_NUMBERS}(-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`),
	description: '<major>.<minor>.<patch> with an optional -<prerelease>',
}

// A version as the Python packaging specification normalises it, of the shapes a release here takes: three numbers,
// then an optional alpha, beta or release candidate. Another spelling of those, such as 2.1.0-rc.1, is published as
// the normalised one, which the tag would not name. A post-release or a development release is not released by a tag.
const PYTHON: VersionForm = {
	pattern: new RegExp(`^${THREE_NUMBERS}((?:a|b|rc)${NUMBER})?$`),
	description: '<major>.<minor>.<patch> with an optional a<n>, b<n> or rc<n>',
}

const VERSION_FORMS: Record<Kind, VersionForm> = { npm: SEMANTIC, python: PYTHON, rust: SEMANTIC, go: SEMANTIC }

// A version that Go reads as a pseudo-version, which names a commit: one whose pre-release part ends in a time of 14
// digits and a revision, right after the base x.0.0, or after `0.` or `<prerelease>.0.` behind any other base. Go
// ignores a tag of such a name and looks for the revision instead. The pattern is that of IsPseudoVersion in
// golang.org/x/mod/module, for a version without build metadata.
const GO_PSEUDO_VERSION = /^[0-9]+\.(?:0\.0-|[0-9]+\.[0-9]+-(?:.*\.)?0\.)[0-9]{14}-[A-Za-z0-9]+$/

/**
 * The parts of a version in the form that a release of its kind of package takes: the major version first, then the
 * pre-release part where the version has one. Any other version is an error, which names where the version is stated.
 */
export function versionParts(kind: Kind, version: string, stated: string): RegExpExecArray {
	const form = VERSION_FORMS[kind]
	const parts = form.pattern.exec(version)
	if (!parts) throw new Error(`the version ${version} of ${stated} is not ${form.description}`)
	if (kind === 'go' && GO_PSEUDO_VERSION.test(version)) {
		throw new Error(`the version ${version} of ${stated} is a pseudo-version to Go, which reads a commit from it and not the tag`)
	}
	return parts
}

/** The version a package.json states. */
function packageJsonVersion(text: string, path: string): string {
	let manifest: unknown
	try {
		manifest = JSON.parse(text)
	} catch {
		throw new Error(`${path} is not JSON`)
	}
	const version = typeof manifest === 'object' && manifest !== null ? (manifest as { version?: unknown }).version : undefined
	if (typeof version !== 'string') throw new Error(`expected a string as the version of ${path}`)
	return version
}

/** The lines of one table of a TOML manifest: those after its header, on a line of its own, and before the next header. */
export function tomlTable(text: string, table: string): string[] {
	const lines: string[] = []
	let inTable = false
	for (const line of text.split(/\r?\n/)) {
		if (/^\s*\[/.test(line)) inTable = line.trim() === `[${table}]`
		else if (inTable) lines.push(line)
	}
	return lines
}

/**
 * The string of one key in one table of a TOML manifest, read by line: the header of the table on a line of its own
 * and, before the next header, exactly one line `key = "<string>"`. This is no TOML reader, and anything else stops
 * the caller. In a release, what the packaging tool itself read is checked later, in the archive it built.
 */
export function tomlString(text: string, table: string, key: string, path: string): string {
	const entry = new RegExp(`^${key}\\s*=\\s*"([^"\\\\]*)"\\s*(?:#.*)?$`)
	const found = tomlTable(text, table).flatMap((line) => entry.exec(line)?.slice(1) ?? [])
	if (found.length !== 1) throw new Error(`expected one line ${key} = "<string>" under [${table}] in ${path}, found ${found.length}`)
	return found[0]!
}

/** The module path a go.mod states, from its one module line. */
export function goModulePath(text: string, path: string): string {
	const found = text.split(/\r?\n/).flatMap((line) => /^module\s+(\S+)\s*(?:\/\/.*)?$/.exec(line)?.slice(1) ?? [])
	if (found.length !== 1) throw new Error(`expected one line module <path> in ${path}, found ${found.length}`)
	return found[0]!
}

/** Go's rule for a module path: the suffix /v<major> from major version 2 on, and none before. */
export const goMajorSuffix = (major: number): string => (major >= 2 ? `/v${major}` : '')

/** The manifest that states a package's version, in the package's directory. A Go module states none. */
const MANIFESTS: Record<Exclude<Kind, 'go'>, { file: string; version: (text: string, path: string) => string }> = {
	npm: { file: 'package.json', version: packageJsonVersion },
	python: { file: 'pyproject.toml', version: (text, path) => tomlString(text, 'project', 'version', path) },
	rust: { file: 'Cargo.toml', version: (text, path) => tomlString(text, 'package', 'version', path) },
}

/** The package a tag names, by the part before its last slash, so that vscode/v1 is no tag of the package v. */
function packageOf(tag: string): Package {
	const prefix = tag.slice(0, tag.lastIndexOf('/') + 1) + 'v'
	const released = PACKAGES.find((candidate) => candidate.prefix === prefix)
	if (!released || !tag.startsWith(prefix)) {
		const tags = PACKAGES.map((candidate) => `${candidate.prefix}<version>`)
		throw new Error(`the tag ${tag} is none of ${tags.slice(0, -1).join(', ')} and ${tags.at(-1)}`)
	}
	return released
}

/**
 * What the tag releases, or an error whose message says why it releases nothing. With a workflow file, nothing either
 * unless that file is the one that releases the tag's package.
 */
export function releaseOf(tag: string, read: ReadFile, workflow?: string): Release {
	const released = packageOf(tag)
	const { prefix, kind, directory, title, latest } = released
	if (workflow !== undefined && workflow !== released.workflow) {
		throw new Error(`the tag ${tag} is released by ${released.workflow}, not by ${workflow}`)
	}

	if (kind === 'go') {
		const version = tag.slice(prefix.length)
		const parts = versionParts(kind, version, `the tag ${tag}`)
		const expected = released.name + goMajorSuffix(Number(parts[1]))
		const manifest = `${directory}/go.mod`
		const module = goModulePath(read(manifest), manifest)
		if (module !== expected) throw new Error(`${manifest} names the module ${module}, but the tag ${tag} releases ${expected}`)
		return { directory, name: module, title, latest, version, prerelease: parts[2] !== undefined }
	}

	const manifest = `${directory}/${MANIFESTS[kind].file}`
	const version = MANIFESTS[kind].version(read(manifest), manifest)
	const parts = versionParts(kind, version, manifest)
	if (tag !== prefix + version) throw new Error(`the tag ${tag} is not ${prefix}${version}, the version of ${manifest}`)
	return { directory, name: released.name, title, latest, version, prerelease: parts[2] !== undefined }
}

/** The release as the lines a job writes to its outputs. No value holds a line break: each has a checked form. */
export const outputLines = (release: Release): string[] =>
	Object.entries(release).map(([name, value]) => `${name}=${value}`)

if (import.meta.main) {
	const [tag, workflow, ...more] = process.argv.slice(2)
	if (tag === undefined || more.length > 0) {
		console.error('usage: bun scripts/release-tag.ts <tag> [<workflow file>]')
		process.exit(2)
	}
	const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
	try {
		console.log(outputLines(releaseOf(tag, (path) => readFileSync(join(root, path), 'utf8'), workflow)).join('\n'))
	} catch (error) {
		console.error(error instanceof Error ? error.message : error)
		process.exitCode = 1
	}
}
