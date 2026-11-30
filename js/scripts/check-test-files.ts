import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const testMarker = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i
const packageTestRoot = /^(?:js|corpus\/runner|compat)\/test(?:\/|$)/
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

const problems = testPathProblems(process.cwd())
if (problems.length) {
	console.error('check.sh: use <package>/test/**/*.test.ts under js, corpus/runner or compat, with visible names and real directories:')
	console.error(problems.sort().join('\n'))
	process.exitCode = 1
}
