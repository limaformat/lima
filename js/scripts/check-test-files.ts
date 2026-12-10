import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const testMarker = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i
const packageTestRoot = /^(?:js|corpus\/runner|compat|cli)\/test(?:\/|$)/
// Bun skips dot directories. Node's test glob skips dot directories and dot files.
const testPath = /^(?:[^./][^/]*\/)*[^./][^/]*\.test\.ts$/

function testPathProblems(root: string, prefix = ''): string[] {
	const problems: string[] = []
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const path = prefix + entry.name
		if (entry.name === 'node_modules' || entry.name === '.git' || path === 'editors') continue
		if (entry.isDirectory()) {
			problems.push(...testPathProblems(join(root, entry.name), path + '/'))
			continue
		}

		const testRoot = packageTestRoot.exec(path)
		// Bun follows directory links when discovering tests. Node's test glob skips them.
		if (testRoot && entry.isSymbolicLink() && statSync(join(root, entry.name), { throwIfNoEntry: false })?.isDirectory()) {
			problems.push(`${path} (symlinked test directory)`)
		} else if (testMarker.test(entry.name) && (!testRoot || !testPath.test(path.slice(testRoot[0].length)))) {
			problems.push(path)
		}
	}
	return problems
}

// Bun stops a test after five seconds by default. A test whose time grows with the corpus or a generator can pass
// that on a slow or busy machine, so each package's Bun test script names its own limit, of a minute or more.
const MINIMUM_TIMEOUT_MS = 60_000

function testScriptProblems(root: string): string[] {
	const problems: string[] = []
	for (const directory of ['js', 'corpus/runner', 'compat', 'cli']) {
		const path = join(root, directory, 'package.json')
		if (!existsSync(path)) continue
		const script: unknown = JSON.parse(readFileSync(path, 'utf8')).scripts?.test
		const timeout = typeof script === 'string' ? /^bun test --timeout ([0-9]+) /.exec(script) : null
		if (!timeout || Number(timeout[1]) < MINIMUM_TIMEOUT_MS)
			problems.push(`${directory}/package.json: the test script must start with "bun test --timeout <milliseconds>", of ${MINIMUM_TIMEOUT_MS} or more`)
	}
	return problems
}

const problems = testPathProblems(process.cwd())
if (problems.length) {
	console.error('check.sh: use <package>/test/**/*.test.ts under js, corpus/runner, compat or cli, with visible names and real directories:')
	console.error(problems.sort().join('\n'))
	process.exitCode = 1
}
const scriptProblems = testScriptProblems(process.cwd())
if (scriptProblems.length) {
	console.error('check.sh: ' + scriptProblems.join('\n'))
	process.exitCode = 1
}
