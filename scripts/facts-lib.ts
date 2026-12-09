import { goMajorSuffix, versionParts, type Kind } from './release-tag-lib.ts'

export type FactValue = string | number | FactTree
export interface FactTree { [key: string]: FactValue }

/**
 * The files that state the facts of the packages, by path. A parser of its format has read each manifest, so that no
 * reader of a format is written here: JSON, TOML, and Go itself for go.mod, as `go mod edit -json` prints it.
 */
export interface PackageSources {
	'js/package.json': unknown
	'python/pyproject.toml': unknown
	'rust/Cargo.toml': unknown
	'go/go.mod': unknown
	/** The text. A Go module states no version, so the changelog's heading of the latest release names it. */
	'go/CHANGELOG.md': string
}

type Source = keyof PackageSources

const isTable = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** The version of the latest release in a changelog: its first heading `## [...]` other than `## [Unreleased]`. */
const latestRelease = (changelog: string, path: Source): string => {
	const headings = [...changelog.matchAll(/^## \[([^\]\n]*)\]/gm)].map((heading) => heading[1])
	const release = headings.find((name) => name !== 'Unreleased')
	if (release === undefined) throw new Error(`expected a heading ## [<version>] of a release in ${path}`)
	return release
}

/**
 * What the packages' own files state: the version of each, the minimum versions of Node.js, Python and Go, the path
 * of the Go module and the runtime dependencies. Whatever a file does not state as expected is an error that names
 * the file.
 */
export const packageFacts = (sources: PackageSources, languageVersion: string) => {
	/** What a parsed file states under a path of keys, undefined where it has no such key. */
	const stated = (path: Source, ...keys: string[]): unknown =>
		keys.reduce<unknown>((table, key) => (isTable(table) ? table[key] : undefined), sources[path])

	/** The first group of a pattern in the string that a file states under these keys. */
	const matched = (expected: string, pattern: RegExp, path: Source, ...keys: string[]): string => {
		const value = stated(path, ...keys)
		const found = typeof value === 'string' ? pattern.exec(value) : null
		if (!found) throw new Error(`expected ${expected} in ${path}, found ${JSON.stringify(value)}`)
		return found[1]
	}

	/** A version in the form that a release of its kind of package takes, by the rules of the release tags. */
	const version = (kind: Kind, value: unknown, path: Source): { text: string; major: number } => {
		if (typeof value !== 'string') throw new Error(`expected a string as the version of ${path}`)
		return { text: value, major: Number(versionParts(kind, value, path)[1]) }
	}

	/** The table that a file states under these keys. A file without the key states an empty one. */
	const table = (path: Source, ...keys: string[]): Record<string, unknown> => {
		const value = stated(path, ...keys)
		if (value === undefined) return {}
		if (!isTable(value)) throw new Error(`expected a table as ${keys.join('.')} in ${path}`)
		return value
	}

	/**
	 * The array that a file states under these keys. A file without the key states an empty one, and so does a null:
	 * `go mod edit -json` of Go 1.22 writes a module without requirements as `"Require": null`.
	 */
	const array = (path: Source, ...keys: string[]): unknown[] => {
		const value = stated(path, ...keys)
		if (value === undefined || value === null) return []
		if (!Array.isArray(value)) throw new Error(`expected an array as ${keys.join('.')} in ${path}`)
		return value
	}

	const typescript = version('npm', stated('js/package.json', 'version'), 'js/package.json')
	const python = version('python', stated('python/pyproject.toml', 'project', 'version'), 'python/pyproject.toml')
	const rust = version('rust', stated('rust/Cargo.toml', 'package', 'version'), 'rust/Cargo.toml')
	const go = version('go', latestRelease(sources['go/CHANGELOG.md'], 'go/CHANGELOG.md'), 'go/CHANGELOG.md')
	for (const [path, { text, major }] of [['js/package.json', typescript], ['python/pyproject.toml', python], ['rust/Cargo.toml', rust]] as const) {
		if (major !== Number(languageVersion.split('.')[0]))
			throw new Error(`the version ${text} of ${path} must follow Lima ${languageVersion}'s major version`)
	}

	// A Go module states its major version in its path, by Go's rule. It is that of the TypeScript version, and that of
	// the release its changelog names.
	const goModule = matched('a module path', /^(.+)$/, 'go/go.mod', 'Module', 'Path')
	for (const [path, { text, major }] of [['js/package.json', typescript], ['go/CHANGELOG.md', go]] as const) {
		const demanded = goModule.replace(/\/v[0-9]+$/, '') + goMajorSuffix(major)
		if (goModule !== demanded)
			throw new Error(`go/go.mod names the module ${goModule}, but the version ${text} of ${path} demands ${demanded}`)
	}

	// A pyproject.toml without dependencies declares none, unless dynamic leaves them to the build backend.
	const dynamic = stated('python/pyproject.toml', 'project', 'dynamic') ?? []
	if (!Array.isArray(dynamic) || dynamic.includes('dependencies'))
		throw new Error(`python/pyproject.toml does not state its dependencies: project.dynamic is ${JSON.stringify(dynamic)}`)
	// Cargo has the dependencies for every target in one table, and those for a single target in a table of that
	// target. A name in several of these tables is one dependency.
	const cargoTargets = Object.keys(table('rust/Cargo.toml', 'target'))
	const cargoDependencies = [
		...Object.keys(table('rust/Cargo.toml', 'dependencies')),
		...cargoTargets.flatMap((target) => Object.keys(table('rust/Cargo.toml', 'target', target, 'dependencies'))),
	]
	// The runtime dependencies each package declares: npm and Cargo in tables, Python and Go in an array.
	const dependencies = {
		typescript: Object.keys(table('js/package.json', 'dependencies')).length,
		python: array('python/pyproject.toml', 'project', 'dependencies').length,
		rust: new Set(cargoDependencies).size,
		go: array('go/go.mod', 'Require').length,
	}

	return {
		versions: { typescript: typescript.text, python: python.text, rust: rust.text, go: go.text },
		node_minimum_version: matched('engines.node ">=<major>.<minor>.<patch>"', /^>=(\d+\.\d+\.\d+)$/, 'js/package.json', 'engines', 'node'),
		python_minimum_version: matched('requires-python = ">=<version>"', /^>=(\d+(?:\.\d+)*)$/, 'python/pyproject.toml', 'project', 'requires-python'),
		go_minimum_version: matched('a go directive of a Go release', /^(\d+\.\d+(?:\.\d+)?)$/, 'go/go.mod', 'Go'),
		go_module_path: goModule,
		runtime_dependencies: Object.values(dependencies).reduce((sum, count) => sum + count, 0),
		runtime_dependencies_by_package: dependencies,
	}
}

export interface TarballByteCounts {
	lima_npm_tarball_bytes: number
	js_yaml_npm_tarball_bytes: number
}

export const selectTarballBytes = (
	platform: NodeJS.Platform,
	measure: () => Promise<TarballByteCounts>,
	readRecordedFacts: () => Record<string, unknown>,
	report: (message: string) => void,
): (() => Promise<TarballByteCounts>) => {
	if (platform === 'linux') return measure
	const name = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform
	report(`Skipping exact npm tarball byte measurements for @limaformat/lima and js-yaml on ${name}. Using the Linux measurements in docs/facts.lima.`)
	return async () => {
		const sizes = readRecordedFacts().package_sizes as Partial<TarballByteCounts> | null | undefined
		const bytes = (key: keyof TarballByteCounts): number => {
			const count = sizes?.[key]
			if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
				throw new Error(`expected a positive byte count for package_sizes.${key} in docs/facts.lima`)
			}
			return count
		}
		return {
			lima_npm_tarball_bytes: bytes('lima_npm_tarball_bytes'),
			js_yaml_npm_tarball_bytes: bytes('js_yaml_npm_tarball_bytes'),
		}
	}
}

/** The words of a text, separated by whitespace. */
export const countWords = (text: string): number => text.trim() === '' ? 0 : text.trim().split(/\s+/).length

/**
 * The words of a specification's Markdown. The marker lines around its example tables render as nothing and are no
 * words of the specification, so they are not counted.
 */
export const countSpecificationWords = (markdown: string, markers: readonly string[]): number =>
	countWords(markdown.split('\n').filter(line => !markers.includes(line)).join('\n'))

export interface MarkerDifference {
	key: string
	actual: string
	expected: string
}

const markerPattern = /<!-- facts:([a-z0-9_.-]+) -->([\s\S]*?)<!-- \/facts -->/g

export const flattenFacts = (facts: FactTree, prefix = ''): Map<string, string | number> => {
	const flat = new Map<string, string | number>()
	for (const [key, value] of Object.entries(facts)) {
		const path = prefix ? `${prefix}.${key}` : key
		if (typeof value === 'object') {
			for (const [nestedKey, nestedValue] of flattenFacts(value, path)) flat.set(nestedKey, nestedValue)
		} else flat.set(path, value)
	}
	return flat
}

export const renderMarkerValue = (value: string | number): string =>
	typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 20 }) : value

export const replaceFactMarkers = (
	source: string,
	facts: FactTree,
): { text: string; differences: MarkerDifference[]; keys: string[] } => {
	const flat = flattenFacts(facts)
	const differences: MarkerDifference[] = []
	const keys: string[] = []
	const text = source.replace(markerPattern, (_whole, key: string, actual: string) => {
		const value = flat.get(key)
		if (value === undefined) throw new Error(`unknown fact marker: ${key}`)
		const expected = renderMarkerValue(value)
		keys.push(key)
		if (actual !== expected) differences.push({ key, actual, expected })
		return `<!-- facts:${key} -->${expected}<!-- /facts -->`
	})
	return { text, differences, keys }
}

const quote = (value: string): string => JSON.stringify(value)

const formatNode = (node: FactTree, indent: number): string[] => {
	const lines: string[] = []
	for (const [key, value] of Object.entries(node)) {
		const prefix = `${'  '.repeat(indent)}${key}:`
		if (typeof value === 'object') lines.push(prefix, ...formatNode(value, indent + 1))
		else lines.push(`${prefix} ${typeof value === 'string' ? quote(value) : String(value)}`)
	}
	return lines
}

export const formatFacts = (facts: FactTree): string =>
	[
		'# Generated by scripts/facts.ts. Do not edit.',
		'# Regenerate with: bun scripts/facts.ts',
		'',
		...formatNode(facts, 0),
		'',
	].join('\n')

export interface FixedPointResult<T> {
	value: T
	rounds: number
}

/** Re-measure after every write because a generated value may affect its own measurement. */
export const reachFixedPoint = async <T>(
	measure: () => Promise<T>,
	apply: (value: T) => Promise<boolean>,
	maxRounds = 5,
): Promise<FixedPointResult<T>> => {
	for (let round = 1; round <= maxRounds; round++) {
		const value = await measure()
		if (!(await apply(value))) return { value, rounds: round }
	}
	throw new Error(`facts did not reach a fixed point after ${maxRounds} rounds`)
}
