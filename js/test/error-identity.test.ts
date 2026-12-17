import assert from 'node:assert/strict'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { CoreWriteError, LimaError, type LimaDiagnostic } from '@limaformat/lima'
import { version } from '../src/version.ts'

const diagnostic: LimaDiagnostic = { code: 'INVALID_DATE', message: 'invalid date', line: 1 }
const limaError = new LimaError(diagnostic)
const writeError = new CoreWriteError('INVALID_VALUE', 'invalid value', ['date'])

test('the error brand version matches the package manifest', () => {
	const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
	assert.equal(version, manifest.version, 'js/src/version.ts must match js/package.json')
})

test('recognizes errors from a second load of the same version', async t => {
	// Bun can reuse a module imported with a different query, so load a copy at a different path.
	const directory = mkdtempSync(join(tmpdir(), 'lima-error-identity-'))
	t.after(() => rmSync(directory, { recursive: true, force: true }))
	copyFileSync(new URL('../package.json', import.meta.url), join(directory, 'package.json'))
	cpSync(new URL('../dist/', import.meta.url), join(directory, 'dist'), { recursive: true })
	const entry = pathToFileURL(join(directory, 'dist', 'index.js'))
	const copy = await import(entry.href) as typeof import('@limaformat/lima')
	assert.notEqual(copy.LimaError, LimaError)
	assert.notEqual(copy.CoreWriteError, CoreWriteError)

	const reader: unknown = new copy.LimaError(diagnostic)
	assert.ok(reader instanceof LimaError)
	assert.equal(reader.line, 1)
	const writer: unknown = new copy.CoreWriteError('INVALID_VALUE', 'invalid value', ['date'])
	assert.ok(writer instanceof CoreWriteError)
	assert.deepEqual(writer.path, ['date'])
	assert.ok(!(reader instanceof CoreWriteError))
	assert.ok(!(writer instanceof LimaError))
})

test('uses the ordinary prototype check for subclasses', () => {
	class ReaderError extends LimaError {
		readonly input = 'date'
	}
	class WriterError extends CoreWriteError {
		readonly input = 'date'
	}
	assert.ok(!(limaError instanceof ReaderError))
	assert.ok(!(writeError instanceof WriterError))
	const reader: unknown = new ReaderError(diagnostic)
	assert.ok(reader instanceof ReaderError)
	assert.equal(reader.input, 'date')
	const writer: unknown = new WriterError('INVALID_VALUE', 'invalid value', ['date'])
	assert.ok(writer instanceof WriterError)
	assert.equal(writer.input, 'date')
})

test('brands errors with the package version without adding enumerable fields', () => {
	for (const [ErrorClass, error, brand] of [
		[LimaError, limaError, Symbol.for('@limaformat/lima/LimaError')],
		[CoreWriteError, writeError, Symbol.for('@limaformat/lima/CoreWriteError')],
	] as const) {
		assert.deepEqual(Object.getOwnPropertyDescriptor(error, brand), {
			value: version, writable: true, enumerable: false, configurable: true,
		})
		assert.ok(!({ [brand]: '0.0.0' } instanceof ErrorClass))
		assert.ok(!(Object.create({ [brand]: version }) instanceof ErrorClass))
		assert.ok(Object.create(ErrorClass.prototype) instanceof ErrorClass)
		for (const nonError of [null, undefined, 1, {}]) assert.ok(!(nonError instanceof ErrorClass))
	}
})

test('proxies can omit error brands from enumeration', () => {
	for (const error of [limaError, writeError]) {
		const proxy = new Proxy(error, { ownKeys: Object.getOwnPropertyNames })
		assert.deepEqual(Object.keys(proxy), Object.keys(error))
		assert.deepEqual({ ...proxy }, { ...error })
		assert.equal(JSON.stringify(proxy), JSON.stringify(error))
	}
})
