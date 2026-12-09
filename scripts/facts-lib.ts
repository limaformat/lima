import { goMajorSuffix, goModulePath, tomlString, tomlTable, type ReadFile } from './release-tag.ts'

export type FactValue = string | number | FactTree
export interface FactTree { [key: string]: FactValue }

// A TOML comment runs to the end of its line. Between the tokens of an array stand whitespace, line ends and comments.
const TOML_COMMENT = '#[^\\n]*(?=\\n|$)'
const TOML_GAP = `(?:\\s|${TOML_COMMENT})*`
const TOML_STRING = '"[^"\\\\]*"'
const TOML_STRINGS = `(?:${TOML_STRING}${TOML_GAP},${TOML_GAP})*(?:${TOML_STRING}${TOML_GAP})?`

/**
 * The strings of one array in one table of a TOML manifest, read as tomlString reads a string: from the one line
 * `key = [`, each `"<string>"` up to the closing bracket, on that line or on the lines after it. Undefined when the
 * table has no line of the key. This is no TOML reader, and any other value stops the caller.
 */
const tomlStrings = (text: string, table: string, key: string, path: string): string[] | undefined => {
	const lines = tomlTable(text, table)
	const entry = new RegExp(`^${key}\\s*=`)
	const entries = lines.flatMap((line, index) => entry.test(line) ? [index] : [])
	if (entries.length === 0) return undefined
	const array = new RegExp(`^${key}[ \\t]*=[ \\t]*\\[${TOML_GAP}(${TOML_STRINGS})\\][ \\t]*(?:${TOML_COMMENT})?(?=\\n|$)`)
	const strings = entries.length === 1 ? array.exec(lines.slice(entries[0]).join('\n'))?.[1] : undefined
	if (strings === undefined) throw new Error(`expected one array ${key} = ["<string>", ...] under [${table}] in ${path}`)
	// A comment can quote a text, which is no string of the array.
	return [...strings.matchAll(/"([^"\\]*)"|#[^\n]*/g)].flatMap((token) => token[1] ?? [])
}

/**
 * The runtime dependencies each package declares: npm `dependencies`, the `dependencies` of `[project]` in
 * pyproject.toml, Cargo `[dependencies]`, Go `require`.
 */
const runtimeDependencies = (read: ReadFile): { typescript: number; python: number; rust: number; go: number } => {
	const npm = JSON.parse(read('js/package.json')) as { dependencies?: Record<string, string> }
	// A pyproject.toml without `dependencies` has none, unless `dynamic` leaves them to the build backend.
	const project = (key: string) => tomlStrings(read('python/pyproject.toml'), 'project', key, 'python/pyproject.toml')
	if (project('dynamic')?.includes('dependencies'))
		throw new Error('python/pyproject.toml does not state its dependencies: dynamic leaves them to the build backend')
	const python = project('dependencies')?.length ?? 0
	const cargo = read('rust/Cargo.toml').split('\n')
	let inDependencies = false
	let rust = 0
	for (const line of cargo) {
		if (/^\s*\[/.test(line)) inDependencies = /^\s*\[dependencies\]\s*$/.test(line)
		else if (inDependencies && /^\s*[A-Za-z0-9_-]+\s*=/.test(line)) rust++
	}
	let go = 0
	let inRequire = false
	for (const line of read('go/go.mod').split('\n')) {
		const text = line.replace(/\/\/.*$/, '').trim()
		if (inRequire) {
			if (text === ')') inRequire = false
			else if (text !== '') go++
		} else if (text === 'require (') inRequire = true
		else if (/^require\s+\S+\s+\S+/.test(text)) go++
	}
	return { typescript: Object.keys(npm.dependencies ?? {}).length, python, rust, go }
}

const majorOf = (version: string): string => version.split('.')[0]

/**
 * What the packages' own files state: the version of each, the minimum Node.js and Python versions, the path of the
 * Go module and the runtime dependencies. The TypeScript and Python versions follow Lima's major version, and the Go
 * module path follows the TypeScript version's.
 */
export const packageFacts = (read: ReadFile, languageVersion: string) => {
	const js = JSON.parse(read('js/package.json')) as { version: string; engines: { node: string } }
	const minimum = /^>=(\d+\.\d+\.\d+)$/.exec(js.engines.node)
	if (!minimum) throw new Error('expected a minimum Node.js version in js/package.json')
	const project = (key: string): string => tomlString(read('python/pyproject.toml'), 'project', key, 'python/pyproject.toml')
	const python = project('version')
	const requiresPython = project('requires-python')
	const pythonMinimum = /^>=(\d+(?:\.\d+)*)$/.exec(requiresPython)
	if (!pythonMinimum) throw new Error(`expected requires-python = ">=<version>" in python/pyproject.toml, found ${JSON.stringify(requiresPython)}`)
	const rust = /^version\s*=\s*"([^"]+)"/m.exec(read('rust/Cargo.toml'))?.[1]
	const go = /^## \[(\d+\.\d+\.\d+)\]/m.exec(read('go/CHANGELOG.md'))?.[1]
	if (typeof js.version !== 'string' || !rust || !go) throw new Error('could not read all package versions')
	for (const [path, version] of [['js/package.json', js.version], ['python/pyproject.toml', python]]) {
		if (majorOf(version) !== majorOf(languageVersion))
			throw new Error(`the version ${version} of ${path} must follow Lima ${languageVersion}'s major version`)
	}
	// A Go module states no version: its path carries the major one, which is that of the TypeScript version.
	const goModule = goModulePath(read('go/go.mod'), 'go/go.mod')
	const demanded = goModule.replace(/\/v[0-9]+$/, '') + goMajorSuffix(Number(majorOf(js.version)))
	if (goModule !== demanded)
		throw new Error(`go/go.mod names the module ${goModule}, but the version ${js.version} of js/package.json demands ${demanded}`)
	const dependencies = runtimeDependencies(read)
	return {
		versions: { typescript: js.version, python, rust, go },
		node_minimum_version: minimum[1],
		python_minimum_version: pythonMinimum[1],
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
