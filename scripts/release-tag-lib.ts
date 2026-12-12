/**
 * The rules of the release tags: what a tag releases, from the manifests as the parsers of their formats read them,
 * and that the package's changelog dates it as its latest release. The header of release-tag.ts, the program that a
 * release workflow runs, states them. Nothing here reads a file, so the rules run under Bun and Node.js. The facts take
 * what a manifest states, and the Go module's latest release, by the same rules (facts-lib.ts).
 */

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
	/**
	 * The heading of a release in the CHANGELOG.md of its directory, before the date that follows it. With Unreleased for
	 * the version, it is the heading of what is not released yet.
	 */
	heading: string
}

export const PACKAGES: readonly Package[] = [
	{ prefix: 'v', kind: 'npm', workflow: 'release.yml', directory: 'js', name: '@limaformat/lima', title: 'Lima for TypeScript', latest: true, heading: '## [<version>]' },
	{ prefix: 'lsp/v', kind: 'npm', workflow: 'release.yml', directory: 'editors/lsp', name: '@limaformat/lima-language-server', title: 'Lima language server', latest: false, heading: '## <version>' },
	{ prefix: 'cli/v', kind: 'npm', workflow: 'release.yml', directory: 'cli', name: '@limaformat/cli', title: 'Lima command-line checker', latest: false, heading: '## [<version>]' },
	{ prefix: 'python/v', kind: 'python', workflow: 'release-python.yml', directory: 'python', name: 'limaformat', title: 'Lima for Python', latest: false, heading: '## [<version>]' },
	{ prefix: 'rust/v', kind: 'rust', workflow: 'release-rust.yml', directory: 'rust', name: 'lima', title: 'Lima for Rust', latest: false, heading: '## [<version>]' },
	{ prefix: 'go/v', kind: 'go', workflow: 'release-go.yml', directory: 'go', name: 'github.com/limaformat/lima/go', title: 'Lima for Go', latest: false, heading: '## [<version>]' },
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

/**
 * A file of a package by its path from the root of the repository: a manifest as the parser of its format reads it,
 * and a changelog as its text.
 */
export type ReadManifest = (path: string) => unknown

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

/** Go's rule for a module path: the suffix /v<major> from major version 2 on, and none before. */
const goMajorSuffix = (major: number): string => (major >= 2 ? `/v${major}` : '')

/**
 * The path of the Go module at a major version: its name among the packages, with Go's suffix of that version. A
 * release tag and the facts expect go.mod to name this path, so neither takes the name from the file it checks.
 */
export const goModuleAt = (major: number): string =>
	PACKAGES.find((candidate) => candidate.kind === 'go')!.name + goMajorSuffix(major)

/**
 * The type of a value as JavaScript names it: Object for a table, Array for an array, and Temporal.PlainDate for a
 * date as Bun reads one from TOML.
 */
const typeOf = (value: unknown): string => Object.prototype.toString.call(value).slice(8, -1)

/** Whether a value of a parsed manifest is a table: neither an array nor a date or a time of TOML. */
export const isTable = (value: unknown): value is Record<string, unknown> => typeOf(value) === 'Object'

/**
 * A value of a parsed manifest as a message shows it, by its type: a string in quotes, an array and a table with
 * their members, a date or a time of TOML behind the name of its type, and a number as it is. JSON would show NaN as
 * null and a date as a string, which a message that expects a string must not.
 */
function shown(value: unknown): string {
	if (typeof value === 'string') return JSON.stringify(value)
	if (Array.isArray(value)) return `[${value.map(shown).join(',')}]`
	if (isTable(value)) return `{${Object.entries(value).map(([key, member]) => `${JSON.stringify(key)}:${shown(member)}`).join(',')}}`
	if (typeof value === 'object' && value !== null) return `${typeOf(value)} ${value}`
	return String(value)
}

/** What a parsed manifest states under a path of keys, undefined where it has no such key. */
export const stated = (manifest: unknown, ...keys: string[]): unknown =>
	keys.reduce<unknown>((table, key) => (isTable(table) ? table[key] : undefined), manifest)

/**
 * The first group of a pattern in the string that a parsed manifest states under a path of keys. Anything else there
 * is an error that names what was expected, the file and what the file states.
 */
export function matched(expected: string, pattern: RegExp, manifest: unknown, path: string, ...keys: string[]): string {
	const value = stated(manifest, ...keys)
	const found = typeof value === 'string' ? pattern.exec(value) : null
	if (!found) throw new Error(`expected ${expected} in ${path}, found ${shown(value)}`)
	return found[1]
}

/** The string that a parsed manifest states under a path of keys, whatever it holds. */
const statedString = (manifest: unknown, path: string, ...keys: string[]): string =>
	matched(`a string as ${keys.join('.')}`, /^(.*)$/s, manifest, path, ...keys)

/**
 * Stops unless a pyproject.toml states a field of [project] itself: one that `dynamic` names is left to the build
 * backend.
 */
export function rejectDynamic(manifest: unknown, path: string, field: string): void {
	const dynamic = stated(manifest, 'project', 'dynamic') ?? []
	if (!Array.isArray(dynamic) || dynamic.includes(field)) {
		throw new Error(`${path} does not state its ${field}: project.dynamic is ${shown(dynamic)}`)
	}
}

/** The version a pyproject.toml states, which `dynamic` must not leave to the build backend. */
function pyprojectVersion(manifest: unknown, path: string): string {
	rejectDynamic(manifest, path, 'version')
	return statedString(manifest, path, 'project', 'version')
}

/** A kind of package whose manifest states its version. A Go module states none. */
export type ManifestKind = Exclude<Kind, 'go'>

/** The manifest that states a package's version, in the package's directory. */
const MANIFESTS: Record<ManifestKind, { file: string; version: (manifest: unknown, path: string) => string }> = {
	npm: { file: 'package.json', version: (manifest, path) => statedString(manifest, path, 'version') },
	python: { file: 'pyproject.toml', version: pyprojectVersion },
	rust: { file: 'Cargo.toml', version: (manifest, path) => statedString(manifest, path, 'package', 'version') },
}

/**
 * The version that the manifest of a kind of package states, from the manifest as the parser of its format read it.
 * A release tag and the facts take it by this one rule. Anything but a string where the version is stated is an error
 * that names the file, the key and what the file states there.
 */
export const manifestVersion = (kind: ManifestKind, manifest: unknown, path: string): string =>
	MANIFESTS[kind].version(manifest, path)

/**
 * The module path that a go.mod names, as `go mod edit -json` prints it under Module.Path. Go prints an empty path
 * for a go.mod without a module line, which names no module.
 */
export const goModulePath = (manifest: unknown, path: string): string =>
	matched('a module path', /^(.+)$/, manifest, path, 'Module', 'Path')

/** A dated heading of a release: the heading, then an em dash and the date, as Keep a Changelog writes them. */
const DATED = /^(.*) — [0-9]{4}-[0-9]{2}-[0-9]{2}$/

/** The changelog of a package, by its path from the root of the repository. */
const changelogOf = (released: Package): string => `${released.directory}/CHANGELOG.md`

/** How a refusal of a changelog begins: the heading that it expects of the latest release, and the file. */
const expectedLatest = (released: Package, version: string): string =>
	`expected ${released.heading.replace('<version>', version)} — <YYYY-MM-DD> as the latest release in ${changelogOf(released)}`

/**
 * The version of a package's latest release, from the text of its changelog: the first level-2 heading other than
 * Unreleased, which must be the package's heading of a version with a date. Nothing below that heading counts, neither
 * an older release nor a heading in a fence or a comment, so a tag of a release older than the newest one, a backport,
 * releases nothing. With a version, the latest release must be that one. A refusal names the file, the heading that it
 * expected and the one that it found. The facts take the version of the Go module from here.
 *
 * The rule reads lines, not Markdown: a level-2 heading is a line that starts with `## `. An indented or underlined
 * heading is none, and a line in a fence or a comment above the latest release is one. The changelogs here write
 * neither.
 */
export function latestRelease(released: Package, changelog: string, version?: string): string {
	const [before, after] = released.heading.split('<version>') as [string, string]
	const heading = changelog.split(/\r?\n/).find((line) => line.startsWith('## ') && line !== `${before}Unreleased${after}`)
	const name = DATED.exec(heading ?? '')?.[1]
	const latest = name?.startsWith(before) && name.endsWith(after) ? name.slice(before.length, name.length - after.length) : undefined
	if (latest === undefined || (version !== undefined && latest !== version)) {
		const found = heading === undefined ? 'no heading of a release' : shown(heading)
		throw new Error(`${expectedLatest(released, version ?? '<version>')}, found ${found}`)
	}
	return latest
}

/**
 * Stops unless the package's changelog dates the version as its latest release. A changelog that cannot be read stops
 * the release too, with the heading that the refusal expected.
 */
function rejectUndated(released: Package, version: string, read: ReadManifest): void {
	let changelog: unknown
	try {
		changelog = read(changelogOf(released))
	} catch (error) {
		throw new Error(`${expectedLatest(released, version)}, but ${error instanceof Error ? error.message : error}`)
	}
	if (typeof changelog !== 'string') throw new Error(`${expectedLatest(released, version)}, found ${shown(changelog)}`)
	latestRelease(released, changelog, version)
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
 * unless that file is the one that releases the tag's package. The changelog is read last, once the tag has its version.
 */
export function releaseOf(tag: string, read: ReadManifest, workflow?: string): Release {
	const released = packageOf(tag)
	const { prefix, kind, directory, title, latest } = released
	if (workflow !== undefined && workflow !== released.workflow) {
		throw new Error(`the tag ${tag} is released by ${released.workflow}, not by ${workflow}`)
	}

	if (kind === 'go') {
		const version = tag.slice(prefix.length)
		const parts = versionParts(kind, version, `the tag ${tag}`)
		const expected = goModuleAt(Number(parts[1]))
		const manifest = `${directory}/go.mod`
		const module = goModulePath(read(manifest), manifest)
		if (module !== expected) throw new Error(`${manifest} names the module ${module}, but the tag ${tag} releases ${expected}`)
		rejectUndated(released, version, read)
		return { directory, name: module, title, latest, version, prerelease: parts[2] !== undefined }
	}

	const manifest = `${directory}/${MANIFESTS[kind].file}`
	const version = manifestVersion(kind, read(manifest), manifest)
	const parts = versionParts(kind, version, manifest)
	if (tag !== prefix + version) throw new Error(`the tag ${tag} is not ${prefix}${version}, the version of ${manifest}`)
	rejectUndated(released, version, read)
	return { directory, name: released.name, title, latest, version, prerelease: parts[2] !== undefined }
}

/** The release as the lines a job writes to its outputs. No value holds a line break: each has a checked form. */
export const outputLines = (release: Release): string[] =>
	Object.entries(release).map(([name, value]) => `${name}=${value}`)
