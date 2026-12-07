#!/usr/bin/env bun
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// The existing word-count tool uses this same classic compiler API.
// @ts-ignore — typescript-classic has no bundled declarations under this alias
import * as ts from '../js/node_modules/typescript-classic/lib/typescript.js'
import { loadCorpus, DEFAULT_SUITES, type SuiteName } from '../corpus/runner/src/loader'
import { loadSuite } from '../corpus/runner/src/lima-2/suite.ts'
import { parseCore } from '../js/src/api'
import { formatFacts, reachFixedPoint, replaceFactMarkers, selectTarballBytes, type FactTree, type TarballByteCounts } from './facts-lib'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const check = process.argv.includes('--check')
const factsPath = join(repoRoot, 'docs/facts.lima')
const markerFiles = [
	'README.md',
	'js/README.md',
	'rust/README.md',
	'go/README.md',
	'editors/lsp/README.md',
	'editors/jetbrains/README.md',
	'editors/tree-sitter-lima/README.md',
	'editors/vscode/README.md',
	'editors/zed/README.md',
	'js/scripts/wordcount.md',
	'docs/corpus-design/README.md',
	'docs/corpus-design/coverage/core.md',
	'docs/corpus-design/coverage/references-2.0.md',
]

const checkOnlyFiles = [
	'docs/guide.md',
	'docs/migrating-from-yaml.md',
	'docs/lima-core-1.0-spec.md',
	'docs/lima-references-1.0-spec.md',
	'docs/lima-references-2.0-spec.md',
] as const

const EDITORIAL_LANGUAGE_DESIGN_SPLIT = {
	yamlComplexityOrSecurityExclusions: 7,
	localeOrFormatAmbiguityExclusions: 5,
	limaTypeOrBoundaryExclusions: 7,
} as const

const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8')

const packageVersion = (): string => {
	const javascript = (JSON.parse(read('js/package.json')) as { version: string }).version
	const rust = /^version\s*=\s*"([^"]+)"/m.exec(read('rust/Cargo.toml'))?.[1]
	const go = /^## \[(\d+\.\d+\.\d+)\]/m.exec(read('go/CHANGELOG.md'))?.[1]
	if (!rust || !go) throw new Error('could not read all package versions')
	const versions = { javascript, rust, go }
	if (new Set(Object.values(versions)).size !== 1) {
		throw new Error(`package versions disagree: ${Object.entries(versions).map(([k, v]) => `${k}=${v}`).join(', ')}`)
	}
	return javascript
}

/** The runtime dependencies each package declares: npm `dependencies`, Cargo `[dependencies]`, Go `require`. */
const runtimeDependencies = (): { typescript: number; rust: number; go: number } => {
	const npm = JSON.parse(read('js/package.json')) as { dependencies?: Record<string, string> }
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
	return { typescript: Object.keys(npm.dependencies ?? {}).length, rust, go }
}

const specVersion = (path: string, name: string): string => {
	const match = new RegExp(`^# Lima ${name} ([0-9]+\\.[0-9]+)`, 'm').exec(read(path))
	if (!match) throw new Error(`could not read ${name} version from ${path}`)
	return match[1]
}

const commandTimeoutMinutes = 5

const command = async (args: string[], cwd: string, extraEnv: Record<string, string> = {}): Promise<string> => {
	const signal = AbortSignal.timeout(commandTimeoutMinutes * 60_000)
	const proc = Bun.spawn(args, { cwd, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...extraEnv }, signal })
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	if (signal.aborted) throw new Error(`${args.join(' ')} timed out after ${commandTimeoutMinutes} minutes`)
	if (code !== 0) throw new Error(`${args.join(' ')} failed (${code}):\n${stderr || stdout}`)
	return stdout
}

const wordCountBucket = async (bucket: string): Promise<{ code: number; comments: number }> => {
	const output = await command([
		process.execPath, 'run', 'scripts/wordcount.ts', '--manifest', 'scripts/wordcount.manifest.json', '--bucket', bucket,
	], join(repoRoot, 'js'))
	const match = /^TOTAL\s+code=(\d+)\s+comment=(\d+)\s+sum=\d+$/m.exec(output)
	if (!match) throw new Error(`wordcount output for ${bucket} had no TOTAL line`)
	return { code: Number(match[1]), comments: Number(match[2]) }
}

const countWords = (text: string): number => text.trim() === '' ? 0 : text.trim().split(/\s+/).length

const languageDesignFacts = () => {
	const spec = read('docs/lima-core-1.0-spec.md')
	const tableStart = spec.indexOf('| Construct | Reason |', spec.indexOf('## 12. Appendix A'))
	if (tableStart === -1) throw new Error('could not find the Core Appendix A exclusions table')
	const tableLines = spec.slice(tableStart).split('\n')
	let appendixExcludedConstructs = 0
	for (const line of tableLines.slice(2)) {
		if (!line.startsWith('|')) break
		appendixExcludedConstructs++
	}
	const editorialTotal = Object.values(EDITORIAL_LANGUAGE_DESIGN_SPLIT).reduce((sum, value) => sum + value, 0)
	if (editorialTotal !== appendixExcludedConstructs) {
		throw new Error(`editorial language-design split totals ${editorialTotal}, but Appendix A has ${appendixExcludedConstructs} rows`)
	}

	let regexLookaroundOrBackreferenceConstructs = 0
	for (const name of readdirSync(join(repoRoot, 'js/src')).filter((item) => item.endsWith('.ts') && !item.endsWith('.test.ts'))) {
		const sourceText = read(`js/src/${name}`)
		const sourceFile = ts.createSourceFile(name, sourceText, ts.ScriptTarget.Latest, true)
		const visit = (node: any) => {
			if (ts.isRegularExpressionLiteral(node)) {
				const literal = node.getText(sourceFile)
				regexLookaroundOrBackreferenceConstructs += literal.match(/\(\?(?:=|!|<=|<!)/g)?.length ?? 0
				regexLookaroundOrBackreferenceConstructs += literal.match(/\\(?:[1-9][0-9]*|k<[^>]+>)/g)?.length ?? 0
			}
			ts.forEachChild(node, visit)
		}
		visit(sourceFile)
	}

	return { appendixExcludedConstructs, regexLookaroundOrBackreferenceConstructs }
}

const jsYamlDir = './node_modules/js-yaml'

const packSize = async (target: string): Promise<number> => {
	const output = await command(['npm', 'pack', '--ignore-scripts', '--dry-run', '--json', target], join(repoRoot, 'js'))
	const result = JSON.parse(output) as { size?: unknown }[]
	const size = Array.isArray(result) && result.length === 1 ? result[0]?.size : undefined
	if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
		throw new Error(`unexpected npm pack result for ${target}`)
	}
	return size
}

const measureTarballByteCounts = async (): Promise<TarballByteCounts> => {
	const [lima, jsYaml] = await Promise.all([packSize('.'), packSize(jsYamlDir)])
	return { lima_npm_tarball_bytes: lima, js_yaml_npm_tarball_bytes: jsYaml }
}

const jsYamlVersion = (): string => {
	const path = join('js', jsYamlDir, 'package.json')
	const pkg = JSON.parse(read(path)) as { version?: unknown } | null
	if (typeof pkg?.version !== 'string' || pkg.version === '') throw new Error(`expected a package version in ${path}`)
	return pkg.version
}

const corpusFacts = async () => {
	const corpusRoot = join(repoRoot, 'corpus')
	const core10Manifest = JSON.parse(read('corpus/manifests/core-1.0.json')) as { baselineCaseCount: number; specVersion: string }
	const core11Manifest = JSON.parse(read('corpus/manifests/core-1.1.json')) as { supersedes: string[] }
	const core13Manifest = JSON.parse(read('corpus/manifests/core-1.3.json')) as { supersedes: string[] }
	const standalone: Partial<Record<SuiteName, number>> = {}
	for (const suite of DEFAULT_SUITES) {
		const loaded = await loadCorpus(corpusRoot, [suite])
		if (loaded.failures.length) throw new Error(`${suite}: ${loaded.failures.length} corpus load failure(s)`)
		standalone[suite] = loaded.cases.length
	}
	const legacyReferences = await loadCorpus(corpusRoot, ['references-1.0'])
	if (legacyReferences.failures.length) throw new Error('references-1.0 corpus has load failures')
	const loaded = await loadCorpus(corpusRoot)
	if (loaded.failures.length) throw new Error(`default corpus has ${loaded.failures.length} load failure(s)`)
	const defaultBySuite = Object.fromEntries(DEFAULT_SUITES.map((suite) => [suite, 0]))
	for (const testCase of loaded.cases) {
		const suite = `${testCase.spec}-${testCase.specVersion}`
		if (!Object.hasOwn(defaultBySuite, suite)) throw new Error(`unexpected default corpus suite ${suite} in ${testCase.sourceFile}`)
		defaultBySuite[suite]++
	}
	const coreCases = loaded.cases.filter((item) => item.spec === 'core').length
	const referencesCases = loaded.cases.length - coreCases
	return {
		standalone,
		defaultBySuite,
		legacyReferences: legacyReferences.cases.length,
		core10Baseline: core10Manifest.baselineCaseCount,
		core10ErrataVersion: core10Manifest.specVersion,
		core11Supersedes: core11Manifest.supersedes.length,
		core13Supersedes: core13Manifest.supersedes.length,
		total: loaded.cases.length,
		coreCases,
		referencesCases,
	}
}

// These measurements in the published comparison belong to the released
// parser and the last three-language run. Fresh measurements of the 2.0
// implementation are recorded separately until the other bindings migrate.
const release = {
	core: { code: 9527, comments: 5991 },
	references: { code: 4359, comments: 1582 },
	tarballBytes: { lima_npm_tarball_bytes: 84279, js_yaml_npm_tarball_bytes: 338050 },
	differential: { seeds: 4, documentsPerSeed: 25000, modes: 2 },
	compatibility: { samples: 16, matching: 14, diverging: 2 },
}

const compatibilityFacts = async () => {
	const output = await command(
		[process.execPath, 'compat/src/run.ts', '--json'],
		repoRoot,
		{ NODE_PATH: join(repoRoot, 'js/node_modules') },
	)
	const reports = JSON.parse(output) as { classification: string }[]
	const matching = reports.filter((report) => report.classification === 'MATCH').length
	return { samples: reports.length, matching, diverging: reports.length - matching }
}

const editorFacts = () => {
	const jetbrainsBuild = read('editors/jetbrains/build.gradle.kts')
	const value = (pattern: RegExp, name: string): string => {
		const match = pattern.exec(jetbrainsBuild)?.[1]
		if (!match) throw new Error(`could not read ${name} from editors/jetbrains/build.gradle.kts`)
		return match
	}
	const lspPackage = JSON.parse(read('editors/lsp/package.json')) as { engines: { node: string } }
	return {
		jetbrainsPluginVersion: value(/^version = "([^"]+)"/m, 'JetBrains plugin version'),
		jetbrainsSinceBuild: value(/sinceBuild = "([^"]+)"/, 'JetBrains since-build'),
		jetbrainsMinimumIdeVersion: value(/intellijIdeaCommunity\("([^"]+)"\)/, 'JetBrains IDE version'),
		lsp4ijMinimumVersion: value(/lsp4ij:([^"]+)"/, 'LSP4IJ version'),
		nodeMinimumVersion: lspPackage.engines.node.replace(/^>=/, ''),
	}
}

interface Measurements {
	version: string
	runtimeDependencies: ReturnType<typeof runtimeDependencies>
	coreVersion: string
	referencesVersion: string
	unicodeVersion: string
	corpus: Awaited<ReturnType<typeof corpusFacts>>
	coreWords: number
	referencesWords: number
	implementation: { code: number; comments: number }
	suite: { cases: number; rules: number; examples: number }
	tarballBytes: TarballByteCounts
	jsYamlVersion: string
	compatibility: Awaited<ReturnType<typeof compatibilityFacts>>
	editors: ReturnType<typeof editorFacts>
	languageDesign: ReturnType<typeof languageDesignFacts>
}

const readTarballBytes = selectTarballBytes(
	process.platform,
	measureTarballByteCounts,
	() => parseCore<{ typescript_2: Record<string, unknown> }>(read('docs/facts.lima')).typescript_2,
	console.log,
)

const measure = async (): Promise<Measurements> => {
	const [implementation, tarballBytes, compatibility] = await Promise.all([
		wordCountBucket('lima-2'),
		readTarballBytes(),
		compatibilityFacts(),
	])
	const suite = loadSuite(join(repoRoot, 'corpus'))
	return {
		suite: { cases: suite.cases.length, rules: suite.spec.rules.size, examples: suite.spec.examples.size },
		version: packageVersion(),
		runtimeDependencies: runtimeDependencies(),
		coreVersion: specVersion('docs/lima-core-1.0-spec.md', 'Core'),
		referencesVersion: specVersion('docs/lima-references-2.0-spec.md', 'References'),
		unicodeVersion: /Unicode (\d+\.\d+)/.exec(read('docs/lima-core-1.0-spec.md'))?.[1] ?? (() => { throw new Error('could not read Unicode version from Core spec') })(),
		corpus: await corpusFacts(),
		coreWords: countWords(read('docs/lima-core-1.0-spec.md')),
		referencesWords: countWords(read('docs/lima-references-2.0-spec.md')),
		implementation,
		tarballBytes,
		jsYamlVersion: jsYamlVersion(),
		compatibility,
		editors: editorFacts(),
		languageDesign: languageDesignFacts(),
	}
}

const round = (value: number, digits = 1): number => Number(value.toFixed(digits))

const packageSizeFacts = ({ lima_npm_tarball_bytes: lima, js_yaml_npm_tarball_bytes: jsYaml }: TarballByteCounts) => ({
	lima_npm_tarball_bytes: lima,
	lima_npm_tarball_kilobytes_decimal: round(lima / 1000),
	js_yaml_npm_tarball_bytes: jsYaml,
	js_yaml_npm_tarball_kilobytes_decimal: Math.round(jsYaml / 1000),
	js_yaml_ratio_to_lima: round(jsYaml / lima),
})

const toFacts = (m: Measurements): FactTree => ({
	packages: {
		version: m.version,
		runtime_dependencies: m.runtimeDependencies.typescript + m.runtimeDependencies.rust + m.runtimeDependencies.go,
		runtime_dependencies_by_package: m.runtimeDependencies,
	},
	editors: {
		jetbrains_plugin_version: m.editors.jetbrainsPluginVersion,
		jetbrains_minimum_ide_build: m.editors.jetbrainsSinceBuild,
		jetbrains_minimum_ide_version: m.editors.jetbrainsMinimumIdeVersion,
		lsp4ij_minimum_version: m.editors.lsp4ijMinimumVersion,
		node_minimum_version: m.editors.nodeMinimumVersion,
	},
	language: { core_version: m.coreVersion, references_version: m.referencesVersion, unicode_version: m.unicodeVersion },
	language_design: {
		appendix_excluded_constructs: m.languageDesign.appendixExcludedConstructs,
		yaml_complexity_or_security_exclusions: EDITORIAL_LANGUAGE_DESIGN_SPLIT.yamlComplexityOrSecurityExclusions,
		locale_or_format_ambiguity_exclusions: EDITORIAL_LANGUAGE_DESIGN_SPLIT.localeOrFormatAmbiguityExclusions,
		lima_type_or_boundary_exclusions: EDITORIAL_LANGUAGE_DESIGN_SPLIT.limaTypeOrBoundaryExclusions,
		regex_lookaround_or_backreference_constructs: m.languageDesign.regexLookaroundOrBackreferenceConstructs,
	},
	corpus: {
		suites: {
			core_1_0: {
				cases: m.corpus.standalone['core-1.0'],
				cases_in_default: m.corpus.defaultBySuite['core-1.0'],
				baseline_cases: m.corpus.core10Baseline,
				latest_errata_version: m.corpus.core10ErrataVersion,
			},
			core_1_1: {
				cases: m.corpus.standalone['core-1.1'],
				cases_in_default: m.corpus.defaultBySuite['core-1.1'],
				superseded_core_1_0_cases: m.corpus.core11Supersedes,
			},
			core_1_2: { cases: m.corpus.standalone['core-1.2'], cases_in_default: m.corpus.defaultBySuite['core-1.2'] },
			core_1_3: {
				cases: m.corpus.standalone['core-1.3'],
				cases_in_default: m.corpus.defaultBySuite['core-1.3'],
				superseded_earlier_cases: m.corpus.core13Supersedes,
			},
			references_1_0: { cases: m.corpus.legacyReferences },
			references_2_0: { cases: m.corpus.standalone['references-2.0'], cases_in_default: m.corpus.defaultBySuite['references-2.0'] },
			references_2_1: { cases: m.corpus.standalone['references-2.1'], cases_in_default: m.corpus.defaultBySuite['references-2.1'] },
		},
		default: { cases: m.corpus.total, core_cases: m.corpus.coreCases, references_cases: m.corpus.referencesCases },
	},
	word_counts: {
		specifications: {
			lima_core: m.coreWords,
			lima_references: m.referencesWords,
			json_rfc_8259: 3998,
			toml: 4254,
			yaml_1_2_2: 21961,
			lima_core_ratio_to_json: round(m.coreWords / 3998),
			lima_core_ratio_to_toml: round(m.coreWords / 4254),
			yaml_ratio_to_lima_core: round(21961 / m.coreWords),
		},
		implementations: {
			lima_core_code: release.core.code,
			lima_core_comments: release.core.comments,
			lima_core_comment_percentage: round(100 * release.core.comments / (release.core.code + release.core.comments)),
			lima_references_code: release.references.code,
			lima_references_comments: release.references.comments,
			js_yaml_code: 11787,
			js_yaml_comments: 2144,
			js_yaml_version: m.jsYamlVersion,
			js_yaml_tag_implementations: 21,
			js_yaml_exposed_schemas: 4,
		},
	},
	package_sizes: packageSizeFacts(release.tarballBytes),
	differential_test: {
		seeds: release.differential.seeds,
		documents_per_seed: release.differential.documentsPerSeed,
		documents: release.differential.seeds * release.differential.documentsPerSeed,
		modes: release.differential.modes,
		parses_per_implementation: release.differential.seeds * release.differential.documentsPerSeed * release.differential.modes,
	},
	compatibility_samples: {
		total: release.compatibility.samples,
		matching: release.compatibility.matching,
		diverging: release.compatibility.diverging,
	},
	typescript_2: {
		corpus: m.suite,
		implementation_words: m.implementation,
		package_sizes: packageSizeFacts(m.tarballBytes),
		compatibility_samples: m.compatibility,
	},
})

const validateFacts = (text: string, expected: FactTree) => {
	const parsed = parseCore(text, { strict: true })
	if (JSON.stringify(parsed) !== JSON.stringify(expected)) throw new Error('docs/facts.lima did not parse back to its source data')
}

const render = (measurements: Measurements) => {
	const facts = toFacts(measurements)
	const factsText = formatFacts(facts)
	validateFacts(factsText, facts)
	const files = new Map<string, { text: string; differences: string[] }>()
	for (const path of markerFiles) {
		const result = replaceFactMarkers(read(path), facts)
		files.set(path, { text: result.text, differences: result.differences.map((d) => `${d.key}: ${JSON.stringify(d.actual)} -> ${JSON.stringify(d.expected)}`) })
	}
	return { factsText, files }
}

const checkOnlyDifferences = (measurements: Measurements): string[] => {
	const expected: { path: typeof checkOnlyFiles[number]; text: string }[] = [
		{ path: 'docs/guide.md', text: `[Lima Core ${measurements.coreVersion}](lima-core-1.0-spec.md) and\n[Lima References ${measurements.referencesVersion}](lima-references-2.0-spec.md)` },
		{ path: 'docs/guide.md', text: `Unicode ${measurements.unicodeVersion}` },
		{ path: 'docs/guide.md', text: `Everything in this section is **Lima References ${measurements.referencesVersion}**` },
		{ path: 'docs/guide.md', text: `References ${measurements.referencesVersion} adds (Core §10.1 + References §7)` },
		{ path: 'docs/guide.md', text: `References ${measurements.referencesVersion} parser. \`parseReferences\` is a deprecated exact alias` },
		{ path: 'docs/guide.md', text: `- [Lima Core ${measurements.coreVersion}](lima-core-1.0-spec.md) and\n  [Lima References ${measurements.referencesVersion}](lima-references-2.0-spec.md)` },
		{ path: 'docs/migrating-from-yaml.md', text: `— ${release.compatibility.samples} hand-authored samples` },
		{ path: 'docs/migrating-from-yaml.md', text: `**${release.compatibility.matching} of those ${release.compatibility.samples} samples parse\nidentically under Lima and js-yaml; ${release.compatibility.diverging} diverge**` },
		{ path: 'docs/migrating-from-yaml.md', text: `statement about these ${release.compatibility.samples}\nsamples, not a general compatibility percentage — ${release.compatibility.samples} hand-picked documents` },
		{ path: 'docs/lima-core-1.0-spec.md', text: `# Lima Core ${measurements.coreVersion} — Normative Specification` },
		{ path: 'docs/lima-core-1.0-spec.md', text: `**Version:** ${measurements.coreVersion}.0` },
		{ path: 'docs/lima-core-1.0-spec.md', text: `This document is the normative specification for Lima Core ${measurements.coreVersion}.` },
		{ path: 'docs/lima-references-1.0-spec.md', text: '# Lima References 1.0 — Normative Specification' },
		{ path: 'docs/lima-references-1.0-spec.md', text: '**Status:** Final · **Version:** 1.0.0' },
		{ path: 'docs/lima-references-2.0-spec.md', text: `# Lima References ${measurements.referencesVersion} — Normative Specification` },
		{ path: 'docs/lima-references-2.0-spec.md', text: `**Version:** ${measurements.referencesVersion}.0` },
		{ path: 'docs/lima-references-2.0-spec.md', text: `unchanged, to Lima Core ${measurements.coreVersion} (` },
	]
	const differences: string[] = []
	for (const path of checkOnlyFiles) {
		if (read(path).includes('<!-- facts:')) differences.push(`${path}: facts markers are not allowed in this Markanto-rendered file`)
	}
	for (const item of expected) {
		if (!read(item.path).includes(item.text)) differences.push(`${item.path}: expected text ${JSON.stringify(item.text)}`)
	}
	return differences
}

const checkOnce = async () => {
	const measurements = await measure()
	const generated = render(measurements)
	const differences: string[] = checkOnlyDifferences(measurements)
	let existingFacts = ''
	try { existingFacts = read('docs/facts.lima') } catch { /* reported below */ }
	if (existingFacts !== generated.factsText) differences.push('docs/facts.lima differs from fresh measurements')
	for (const [path, file] of generated.files) {
		for (const difference of file.differences) differences.push(`${path}: ${difference}`)
	}
	if (differences.length) {
		for (const difference of differences) console.error(difference)
		process.exitCode = 1
	} else console.log('facts are current')
}

const writeOnce = async (measurements: Measurements): Promise<boolean> => {
	const generated = render(measurements)
	let changed = false
	let oldFacts = ''
	try { oldFacts = read('docs/facts.lima') } catch { /* new file */ }
	if (oldFacts !== generated.factsText) {
		writeFileSync(factsPath, generated.factsText)
		changed = true
	}
	for (const [path, file] of generated.files) {
		if (read(path) !== file.text) {
			writeFileSync(join(repoRoot, path), file.text)
			changed = true
		}
	}
	return changed
}

if (check) await checkOnce()
else {
	const result = await reachFixedPoint(measure, writeOnce, 5)
	console.log(`facts updated; fixed point reached in ${result.rounds} round(s)`)
}
