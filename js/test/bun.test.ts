/// <reference types="bun" />
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { LimaError, parse } from '../src/index.ts'
import lima from '../src/bun/index.ts'
import { readLima } from '../src/bun/read.ts'
import { DOCUMENT_BYTES } from '../src/limits.ts'

const root = join(import.meta.dirname, '..')
const fixtures = join(import.meta.dirname, 'fixtures/bun')
const bun = process.versions.bun ? process.execPath : 'bun'

function load(path: string): string {
	const modules: string[] = []
	lima.setup({
		onLoad({ filter }, hook) {
			assert.ok(filter.test(path))
			assert.ok(!filter.test(path + '.txt'))
			const module = hook({ path })
			assert.equal(module.loader, 'js')
			modules.push(module.contents)
		},
	})
	assert.equal(modules.length, 1)
	return modules[0]
}

function tempDirectory(t: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), 'lima-bun-'))
	t.after(() => rmSync(directory, { recursive: true, force: true }))
	return directory
}

function importSource(t: TestContext, contents: string) {
	const path = join(tempDirectory(t), 'value.mjs')
	writeFileSync(path, contents)
	return import(pathToFileURL(path).href)
}

function run(command: string, args: string[], cwd: string) {
	const { error, status, stdout, stderr } = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120_000 })
	if (error) throw error
	assert.equal(status, 0, stdout + stderr)
}

test('bun run imports Lima files with the configured preload', () => {
	run(bun, ['run', './verify.ts', '--run'], fixtures)
})

test('bun test imports Lima files with the configured test preload', () => {
	run(bun, ['test', '--timeout', '120000', './verify.ts'], fixtures)
})

test('bun run recognizes the cause from a preload in another package copy', { skip: !process.versions.bun }, t => {
	const directory = tempDirectory(t)
	cpSync(fixtures, directory, { recursive: true })
	for (const copy of [join(directory, 'node_modules', '@limaformat', 'lima'), join(directory, 'preload')]) {
		cpSync(join(root, 'dist'), join(copy, 'dist'), { recursive: true })
		copyFileSync(join(root, 'package.json'), join(copy, 'package.json'))
	}
	writeFileSync(join(directory, 'bunfig.toml'), 'preload = ["./preload/dist/bun/preload.js"]\n')
	run(bun, ['run', './verify.ts', '--run'], directory)
})

test('the Bun preload registers the plugin once', () => {
	run('node', ['--input-type=module', '-e', `
		import assert from 'node:assert/strict'
		const registrations = []
		globalThis.Bun = { plugin: plugin => { registrations.push(plugin) } }
		const { default: lima } = await import('@limaformat/lima/bun')
		assert.deepStrictEqual(registrations, [])
		await import('@limaformat/lima/bun/preload')
		await import('@limaformat/lima/bun/preload')
		assert.equal(registrations.length, 1)
		assert.equal(registrations[0], lima)
	`], root)
})

test('Bun.build emits the parsed value with the explicit plugin', { skip: !process.versions.bun }, async t => {
	const result = await Bun.build({
		entrypoints: [join(fixtures, 'app.ts')], outdir: tempDirectory(t), plugins: [lima], minify: true,
	})
	assert.equal(result.outputs.length, 1)
	const { default: value } = await import(pathToFileURL(result.outputs[0].path).href)
	assert.deepStrictEqual(value, parse(readFileSync(join(fixtures, 'values.lima'), 'utf8')))
})

test('Bun.build reports the location of a Lima parse error', { skip: !process.versions.bun }, async () => {
	const result = await Bun.build({ entrypoints: [join(fixtures, 'malformed.lima')], plugins: [lima], throw: false })
	assert.equal(result.success, false)
	assert.match(result.logs[0].message, /malformed\.lima:2:9: .*unresolved reference/)
})

test('packs repeated reference contents while retaining distinct copies', async t => {
	const path = join(fixtures, 'shared.lima')
	const expected = parse(readFileSync(path, 'utf8'))
	const contents = load(path)
	const sizeLimit = JSON.stringify(expected).length / 2
	assert.ok(contents.length < sizeLimit, `emitted ${contents.length} characters`)
	if (process.versions.bun) {
		const result = await Bun.build({ entrypoints: [path], plugins: [lima], minify: true })
		assert.ok(result.outputs[0].size < sizeLimit, `bundled ${result.outputs[0].size} bytes`)
	}
	const { default: value } = await importSource(t, contents)
	assert.deepStrictEqual(value, expected)
	const seen = new Set<object>()
	function checkCopies(member: unknown) {
		if (typeof member !== 'object' || member === null) return
		assert.ok(!seen.has(member), 'each occurrence has its own object')
		seen.add(member)
		Object.values(member).forEach(checkCopies)
	}
	checkCopies(value)
})

test('keeps strict UTF-8 and locations supplied by the parser', t => {
	const path = join(tempDirectory(t), 'input.lima')

	writeFileSync(path, ' '.repeat(DOCUMENT_BYTES))
	assert.equal(load(path), 'export default {__proto__:null};')
	assert.throws(() => readLima(path, text => parse(text, { partials: { p: NaN } })), (error: unknown) => {
		assert.ok(error instanceof Error && error.cause instanceof LimaError)
		assert.equal(error.cause.code, 'INVALID_PARTIAL')
		assert.equal(error.message, `${path}: ${error.cause.message}`)
		return true
	})

	for (const [text, code] of [
		[' '.repeat(DOCUMENT_BYTES + 1), 'RESOURCE_LIMIT'],
		['\uFEFFtitle: Field notes', 'UNSUPPORTED_YAML'],
	]) {
		writeFileSync(path, text)
		assert.throws(() => load(path), (error: unknown) => {
			assert.ok(error instanceof Error && error.cause instanceof LimaError)
			const cause = error.cause
			assert.equal(cause.code, code)
			assert.equal(cause.line, 1)
			assert.equal(cause.column, undefined)
			assert.equal(error.message, `${path}:1: ${cause.message}`)
			assert.throws(() => parse(text), { code, line: 1, message: cause.message })
			return true
		})
	}

	writeFileSync(path, Buffer.from([0xff]))
	assert.throws(() => load(path), (error: unknown) => {
		assert.ok(error instanceof Error && error.cause instanceof TypeError)
		assert.equal(error.message, `${path}: ${error.cause.message}`)
		return true
	})
})

test('the source preload registers the loader with Bun', { skip: !process.versions.bun }, async t => {
	t.after(() => Bun.plugin.clearAll())
	await import('../src/bun/preload.ts')
	const { default: value } = await import('./fixtures/bun/values.lima')
	assert.deepStrictEqual(value, parse(readFileSync(join(fixtures, 'values.lima'), 'utf8')))
})
