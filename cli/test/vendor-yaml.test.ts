import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { inTree, type Run } from './run.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..')
const SCRIPT = 'scripts/vendor-yaml.ts'
const PACKAGES = ['cli', 'editors/lsp', 'editors/vscode']
const INSTALLED = 'cli/node_modules/yaml'
const VENDORED = 'cli/vendor/yaml'

function withCopies(body: (root: string, run: (...args: string[]) => Run) => void) {
	const paths = [SCRIPT, ...PACKAGES.map(directory => `${directory}/package.json`)]
	inTree(Object.fromEntries(paths.map(path => [path, readFileSync(join(REPOSITORY, path))])), root => {
		cpSync(join(REPOSITORY, INSTALLED), join(root, INSTALLED), { recursive: true })
		const run = (...args: string[]): Run => {
			const { error, status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 })
			if (error) throw error
			return { status, stdout, stderr }
		}
		assert.deepEqual(run(), { status: 0, stdout: '', stderr: '' })
		body(root, run)
	})
}

test('the vendor check refuses an entry that is neither a regular file nor a directory', () => withCopies((root, run) => {
	const entry = join(VENDORED, 'link')
	symlinkSync(join(root, INSTALLED), join(root, entry), 'junction')
	const result = run('--check')
	assert.equal(result.status, 1)
	assert.ok(result.stderr.includes(`Expected a regular file or directory: ${entry}`))
}))

test('the vendor check explains how to supply a missing install', () => withCopies((root, run) => {
	unlinkSync(join(root, INSTALLED, 'package.json'))
	const result = run('--check')
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Install the CLI development dependencies before checking or copying yaml/)
}))

test('the vendor check refuses an installed package named something other than yaml', () => withCopies((root, run) => {
	const path = join(root, INSTALLED, 'package.json')
	const manifest = JSON.parse(readFileSync(path, 'utf8'))
	manifest.name = 'other'
	writeFileSync(path, JSON.stringify(manifest))
	const result = run('--check')
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Expected the installed package to be named yaml, found "other"/)
}))

for (const [description, change] of [
	['changed', (root: string) => writeFileSync(join(root, VENDORED, 'LICENSE'), 'changed')],
	['missing', (root: string) => unlinkSync(join(root, VENDORED, 'LICENSE'))],
	['extra', (root: string) => writeFileSync(join(root, VENDORED, 'extra.js'), '')],
] as const) {
	test(`the vendor check refuses a ${description} file`, () => withCopies((root, run) => {
		change(root)
		const result = run('--check')
		assert.equal(result.status, 1)
		assert.match(result.stderr, /Regenerate it with bun scripts\/vendor-yaml\.ts/)
	}))
}

test('the vendor check names the regeneration command when the entire copy is missing', () => withCopies((root, run) => {
	const vendor = join(root, VENDORED)
	rmSync(vendor, { recursive: true })
	const result = run('--check')
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Regenerate it with bun scripts\/vendor-yaml\.ts/)
	assert.ok(!existsSync(vendor))
}))

for (const directory of PACKAGES) {
	test(`the vendor check refuses a different pin in ${directory}`, () => withCopies((root, run) => {
		const path = join(root, directory, 'package.json')
		const manifest = JSON.parse(readFileSync(path, 'utf8'))
		manifest.devDependencies.yaml = '0.0.0'
		writeFileSync(path, JSON.stringify(manifest))
		const result = run('--check')
		assert.equal(result.status, 1)
		assert.ok(result.stderr.includes(`The installed yaml version must match the exact pin in ${directory}/package.json`))
	}))
}

test('the vendor script refuses an unknown argument', () => withCopies((_, run) => {
	const result = run('--unknown')
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Usage: bun scripts\/vendor-yaml\.ts \[--check\]/)
}))

test('the vendor check accepts the generated browser manifest at its native path', () => withCopies((root, run) => {
	const manifest = join('browser', 'package.json')
	assert.deepEqual(readFileSync(join(root, VENDORED, manifest)), readFileSync(join(root, INSTALLED, manifest)))
	assert.deepEqual(run('--check'), { status: 0, stdout: '', stderr: '' })
}))

test('the copy includes every browser distribution file and declaration even when unreferenced', () => withCopies((root, run) => {
	const browser = join('browser', 'dist', 'unreferenced.txt')
	const declaration = join('dist', 'unreferenced.d.ts')
	const implementation = join('dist', 'unreferenced.js')
	const rootDeclaration = 'unreferenced.d.ts'
	const bytes = Buffer.from('/* unreferenced */\r\n')
	for (const path of [browser, declaration, implementation, rootDeclaration]) writeFileSync(join(root, INSTALLED, path), bytes)
	assert.deepEqual(run(), { status: 0, stdout: '', stderr: '' })
	for (const path of [browser, declaration]) assert.deepEqual(readFileSync(join(root, VENDORED, path)), bytes)
	for (const path of [implementation, rootDeclaration]) assert.ok(!existsSync(join(root, VENDORED, path)))
	assert.deepEqual(run('--check'), { status: 0, stdout: '', stderr: '' })
}))

test('the vendor check leaves the files and their modification times as they were', () => withCopies((root, run) => {
	const paths = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
		.map(entry => join(entry.parentPath, entry.name)).sort()
	const old = new Date('2000-01-01T00:00:00Z')
	for (const path of paths()) utimesSync(path, old, old)
	const snapshot = () => paths().map(path => [path, readFileSync(path), statSync(path).mtimeMs])
	const before = snapshot()
	assert.deepEqual(run('--check'), { status: 0, stdout: '', stderr: '' })
	assert.deepEqual(snapshot(), before)
}))
