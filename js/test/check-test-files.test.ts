import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

function checkTestFiles(files: string[], setup?: (cwd: string) => void) {
	const cwd = mkdtempSync(join(tmpdir(), 'lima-test-files-'))
	try {
		for (const file of files) {
			const path = join(cwd, file)
			mkdirSync(dirname(path), { recursive: true })
			writeFileSync(path, '')
		}
		setup?.(cwd)
		const result = spawnSync('node', [join(import.meta.dirname, '../scripts/check-test-files.ts')], {
			cwd, encoding: 'utf8', timeout: 30_000,
		})
		if (result.error) throw result.error
		return result
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
}

test('accepts tests in each package and prunes dependencies, Git and editors', () => {
	const result = checkTestFiles([
		'js/test/nested folder/good.test.ts',
		'corpus/runner/test/good.test.ts',
		'compat/test/good.test.ts',
		'cli/test/good.test.ts',
		'js/node_modules/dependency.spec.js',
		'.git/worktree.test.js',
		'editors/src/grammar.test.ts',
	])
	assert.strictEqual(result.status, 0, result.stderr)
})

test('reports misplaced, misnamed and hidden tests', () => {
	const files = [
		'root.test.ts',
		'odd_SPEC.MJS',
		'js/editors/x.test.ts',
		'corpus/test/x.test.ts',
		'js/src/misplaced.test.ts',
		'cli/src/misplaced.test.ts',
		'js/test/wrong-extension.test.tsx',
		'js/test/wrong-case.TEST.ts',
		'js/test/.hidden/missed.test.ts',
		'js/test/.hidden.test.ts',
	]
	const result = checkTestFiles(files)
	assert.strictEqual(result.status, 1, result.stderr)
	for (const file of files) assert.ok(result.stderr.includes(file), result.stderr)
})

test('reports symlinked directories in package test paths', () => {
	const result = checkTestFiles(['js/test/nested/good.test.ts'], (cwd) => {
		symlinkSync(join(cwd, 'js/test/nested'), join(cwd, 'js/test/linked'), 'junction')
		mkdirSync(join(cwd, 'compat'))
		symlinkSync(join(cwd, 'js/test/nested'), join(cwd, 'compat/test'), 'junction')
	})
	assert.strictEqual(result.status, 1, result.stderr)
	assert.ok(result.stderr.includes('js/test/linked (symlinked test directory)'), result.stderr)
	assert.ok(result.stderr.includes('compat/test (symlinked test directory)'), result.stderr)
})

test('a package test script names its own time limit for Bun', () => {
	const script = (test: string) => (cwd: string) => writeFileSync(join(cwd, 'js/package.json'), JSON.stringify({ scripts: { test } }))
	// The limit is compared as a number with the minimum the message states, which itself passes.
	for (const test of ['bun test --timeout 300000 ./test', 'bun test --timeout 60000 ./test'])
		assert.strictEqual(checkTestFiles(['js/test/good.test.ts'], script(test)).status, 0, test)
	for (const test of ['bun test ./test', 'bun test --timeout 5000 ./test', 'bun test --timeout 59999 ./test', 'bun test --timeout',
		'bun test --timeout 6e4 ./test', 'bun test --timeout 60000']) {
		const result = checkTestFiles(['js/test/good.test.ts'], script(test))
		assert.strictEqual(result.status, 1, result.stderr)
		assert.match(result.stderr, /js\/package\.json: the test script must start with "bun test --timeout <milliseconds>", of 60000 or more/)
	}
	// Each package whose tests Bun runs is held to it, by its own manifest.
	const cli = checkTestFiles(['cli/test/good.test.ts'], (cwd) => writeFileSync(join(cwd, 'cli/package.json'), JSON.stringify({ scripts: { test: 'bun test ./test' } })))
	assert.strictEqual(cli.status, 1, cli.stderr)
	assert.match(cli.stderr, /cli\/package\.json: the test script must start with "bun test --timeout <milliseconds>", of 60000 or more/)
})
