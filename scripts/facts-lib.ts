import { goModuleAt, goModulePath, isTable, latestRelease, manifestVersion, matched, PACKAGES, rejectDynamic, stated, versionParts, type Kind, type ManifestKind } from './release-tag-lib.ts'

export type FactValue = string | number | FactTree
export interface FactTree { [key: string]: FactValue }

/**
 * The files that state the facts of the packages, by path. A parser of its format has read each manifest, so that no
 * reader of a format is written here: JSON, TOML, and Go itself for go.mod, as `go mod edit -json` prints it.
 */
export interface PackageSources {
	'js/package.json': unknown
	'cli/package.json': unknown
	'python/pyproject.toml': unknown
	'rust/Cargo.toml': unknown
	'go/go.mod': unknown
	/** The text. A Go module states no version, so the changelog's dated heading of the latest release names it. */
	'go/CHANGELOG.md': string
}

type Source = keyof PackageSources

/**
 * What the packages' own files state: the version of each, the command-line checker's included, the minimum versions
 * of Node.js (for the reader and for the checker), Python and Go, the path of the Go module and the runtime
 * dependencies of the readers. Whatever a file does not state as expected is an error that names the file.
 */
export const packageFacts = (sources: PackageSources, languageVersion: string) => {
	/** A version in the form that a release of its kind of package takes, by the rules of the release tags. */
	const version = (kind: Kind, text: string, path: Source): { text: string; major: number } =>
		({ text, major: Number(versionParts(kind, text, path)[1]) })

	/** The version that the manifest of a package states, as a release tag of the package takes it. */
	const statedVersion = (kind: ManifestKind, path: Source) => version(kind, manifestVersion(kind, sources[path], path), path)

	/** A minimum version: the first group of a pattern in the string that a file states under these keys. */
	const minimum = (expected: string, pattern: RegExp, path: Source, ...keys: string[]): string =>
		matched(expected, pattern, sources[path], path, ...keys)

	/** The minimum version of Node.js that a package.json states. */
	const nodeMinimum = (path: 'js/package.json' | 'cli/package.json'): string =>
		minimum('engines.node ">=<major>.<minor>.<patch>"', /^>=(\d+\.\d+\.\d+)$/, path, 'engines', 'node')

	/** The table that a file states under these keys. A file without the key states an empty one. */
	const table = (path: Source, ...keys: string[]): Record<string, unknown> => {
		const value = stated(sources[path], ...keys)
		if (value === undefined) return {}
		if (!isTable(value)) throw new Error(`expected a table as ${keys.join('.')} in ${path}`)
		return value
	}

	/**
	 * The array that a file states under these keys. A file without the key states an empty one, and so does a null:
	 * `go mod edit -json` of Go 1.22 writes a module without requirements as `"Require": null`.
	 */
	const array = (path: Source, ...keys: string[]): unknown[] => {
		const value = stated(sources[path], ...keys)
		if (value === undefined || value === null) return []
		if (!Array.isArray(value)) throw new Error(`expected an array as ${keys.join('.')} in ${path}`)
		return value
	}

	const typescript = statedVersion('npm', 'js/package.json')
	const cli = statedVersion('npm', 'cli/package.json')
	const python = statedVersion('python', 'python/pyproject.toml')
	const rust = statedVersion('rust', 'rust/Cargo.toml')
	// The Go module's latest release, by the rule that a release tag of the module applies to its changelog.
	const goPackage = PACKAGES.find((candidate) => candidate.kind === 'go')!
	const go = version('go', latestRelease(goPackage, sources['go/CHANGELOG.md']), 'go/CHANGELOG.md')
	for (const [path, { text, major }] of [['js/package.json', typescript], ['cli/package.json', cli], ['python/pyproject.toml', python], ['rust/Cargo.toml', rust]] as const) {
		if (major !== Number(languageVersion.split('.')[0]))
			throw new Error(`the version ${text} of ${path} must follow Lima ${languageVersion}'s major version`)
	}

	// A Go module states its major version in its path, by Go's rule. It is that of the TypeScript version, and that of
	// the release its changelog names. The path is the one that a release tag of the module expects.
	const goModule = goModulePath(sources['go/go.mod'], 'go/go.mod')
	for (const [path, { text, major }] of [['js/package.json', typescript], ['go/CHANGELOG.md', go]] as const) {
		const demanded = goModuleAt(major)
		if (goModule !== demanded)
			throw new Error(`go/go.mod names the module ${goModule}, but the version ${text} of ${path} demands ${demanded}`)
	}

	// A pyproject.toml without dependencies declares none, unless dynamic leaves them to the build backend.
	rejectDynamic(sources['python/pyproject.toml'], 'python/pyproject.toml', 'dependencies')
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
		versions: { typescript: typescript.text, python: python.text, rust: rust.text, go: go.text, cli: cli.text },
		node_minimum_version: nodeMinimum('js/package.json'),
		cli_node_minimum_version: nodeMinimum('cli/package.json'),
		python_minimum_version: minimum('requires-python = ">=<version>"', /^>=(\d+(?:\.\d+)*)$/, 'python/pyproject.toml', 'project', 'requires-python'),
		go_minimum_version: minimum('a go directive of a Go release', /^(\d+\.\d+(?:\.\d+)?)$/, 'go/go.mod', 'Go'),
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
const countWords = (text: string): number => text.trim() === '' ? 0 : text.trim().split(/\s+/).length

/** Count specification Markdown, excluding example markers and ordered list ordinals outside fenced code. */
export function countSpecificationWords(markdown: string, markers: readonly string[] = []): number {
	const lines: string[] = []
	let fence: string | undefined
	for (const line of markdown.split(/\r?\n/)) {
		const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
		if (fence) {
			lines.push(line)
			if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined
		} else if (delimiter) {
			lines.push(line)
			fence = delimiter[1]
		} else if (!markers.includes(line)) {
			lines.push(line.replace(/^[ \t]*\d{1,9}[.)](?=[ \t]|$)/, ''))
		}
	}
	return countWords(lines.join('\n'))
}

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

/** The file whose section "Measured front matter" is the dated record of the front matter survey. */
export const FRONT_MATTER_SURVEY_PATH = 'docs/migrating-from-yaml.md'

/** A count as the record types it and a marker renders it: digits in groups of three, separated by commas. */
const surveyCount = /^(?:0|[1-9][0-9]{0,2}(?:,[0-9]{3})*)$/

/**
 * The facts of the front matter survey, read from its dated record: the date and the total of blocks, each the only
 * one in bold in the section, and the blocks of the outcomes "Same value" and "Different value" of its table, whose
 * rows must add up to the total. `different_value_in_words` is the count of different values as a sentence says it,
 * "no value" for none. A section in another form is an error that says what it lacks.
 */
export const frontMatterSurveyFacts = (markdown: string) => {
	const title = 'Measured front matter'
	const fail = (reason: string) => new Error(`${FRONT_MATTER_SURVEY_PATH}, section "${title}": ${reason}`)
	const lines = markdown.split(/\r?\n/)
	const start = lines.indexOf(`## ${title}`)
	if (start === -1) throw new Error(`${FRONT_MATTER_SURVEY_PATH} has no heading "## ${title}"`)
	const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line))
	const section = lines.slice(start + 1, end === -1 ? lines.length : end)

	const only = (pattern: RegExp, what: string): string => {
		const found = [...section.join('\n').matchAll(pattern)]
		if (found.length !== 1) throw fail(`expected one ${what}, found ${found.length}`)
		return found[0][1]
	}
	const count = (text: string, what: string): number => {
		if (!surveyCount.test(text)) throw fail(`${what} is ${JSON.stringify(text)}, not a count such as 1,234`)
		return Number(text.replaceAll(',', ''))
	}
	const date = only(/\*\*([0-9]{4}-[0-9]{2}-[0-9]{2})\*\*/g, 'date in bold, such as **2026-12-07**')
	const blocks = count(only(/\*\*([0-9,]+)\*\*\s+front\s+matter\s+blocks/g, 'total in bold before "front matter blocks"'), 'the total')

	const header = section.indexOf('| Outcome | Blocks |')
	if (header === -1 || section[header + 1] !== '| --- | ---: |') {
		throw fail('expected a table with the header "| Outcome | Blocks |" and the line "| --- | ---: |" below it')
	}
	const outcomes = new Map<string, number>()
	for (const row of section.slice(header + 2)) {
		if (!row.startsWith('|')) break
		const cells = /^\| ([^|]+) \| ([^|]+) \|$/.exec(row)
		if (!cells) throw fail(`the row ${JSON.stringify(row)} is not an outcome and its blocks`)
		if (outcomes.has(cells[1])) throw fail(`the outcome "${cells[1]}" has two rows`)
		outcomes.set(cells[1], count(cells[2], `the count of "${cells[1]}"`))
	}
	const outcome = (name: string): number => {
		const outcomeBlocks = outcomes.get(name)
		if (outcomeBlocks === undefined) throw fail(`the table has no row "${name}"`)
		return outcomeBlocks
	}
	const sameValue = outcome('Same value')
	const differentValue = outcome('Different value')
	const sum = [...outcomes.values()].reduce((total, outcomeBlocks) => total + outcomeBlocks, 0)
	if (sum !== blocks) {
		throw fail(`the rows of the table add up to ${renderMarkerValue(sum)} blocks, but the section counts ${renderMarkerValue(blocks)}`)
	}
	return {
		date,
		blocks,
		same_value: sameValue,
		different_value: differentValue,
		different_value_in_words: differentValue === 0 ? 'no value' : `${renderMarkerValue(differentValue)} value${differentValue === 1 ? '' : 's'}`,
	}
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
