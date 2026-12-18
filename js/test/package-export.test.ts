import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { inspectCore, LimaError, parse, parseCore, parseReferences, splitFrontMatter } from '@limaformat/lima'
import { limaEngine } from '@limaformat/lima/gray-matter'

describe('package export', () => {
	it('exports parseCore, parseReferences and parse as functions', () => {
		assert.strictEqual(typeof parseCore, 'function')
		assert.strictEqual(typeof parseReferences, 'function')
		assert.strictEqual(typeof parse, 'function')
		assert.strictEqual(parseReferences, parse)
	})

	it('parses a document through the published entry point', () => {
		assert.deepStrictEqual(parse('title: Hello\ncopy: ${title}'), { __proto__: null, title: 'Hello', copy: 'Hello' })
	})

	it('parseCore is reference-unaware, matching the src implementation', () => {
		assert.deepStrictEqual(parseCore('a: ${b}\nb: value'), { __proto__: null, a: '${b}', b: 'value' })
	})

	it('splits a Markdown file at its front matter fences', () => {
		const split = splitFrontMatter('---\r\ntitle: Hello\r\n---\r\n# Hello\r\n')
		assert.deepStrictEqual(split, {
			kind: 'present', document: 'title: Hello\r\n', body: '# Hello\r\n',
			documentStartLine: 2, documentStart: 5, documentEnd: 19, bodyStart: 24,
		})
	})

	it('reads and writes front matter with the gray-matter engine, as gray-matter passes it', () => {
		const engine = limaEngine()
		assert.deepStrictEqual(engine.parse('\ntitle: Hello\ncopy: ${title}'), { __proto__: null, title: 'Hello', copy: '${title}' })
		assert.strictEqual(engine.stringify({ title: 'Hello' }), 'title: Hello\n')
		// The subpath reads with the module of the main entry point.
		assert.throws(() => engine.parse('\ntitle: One\ntitle: Two'), error => error instanceof LimaError && error.line === 2)
	})

	it('inspects a document with the places of its diagnostics, keys and scalars', () => {
		assert.deepStrictEqual(inspectCore('a: 1.10\na: [[]]'), {
			diagnostics: [
				{ code: 'DUPLICATE_KEY', line: 2, key: 'a', message: 'Lima: duplicate key: "a" at line 2',
					severity: 'warning', position: { line: 2, column: 1, offset: 8 }, detail: 'duplicate key: "a"' },
				{ code: 'INVALID_FLOW_SYNTAX', line: 2, message: 'Lima: forbidden nested collection: "[]" at line 2',
					severity: 'error', position: { line: 2, column: 5, offset: 12 }, detail: 'forbidden nested collection: "[]"' },
			],
			keys: [],
			scalars: [],
		})
		const { keys, scalars } = inspectCore('a: 1.10')
		assert.deepStrictEqual(keys, [{ path: ['a'],
			span: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 2, offset: 1 } } }])
		assert.deepStrictEqual(scalars, [{ path: ['a'], kind: 'float', spelling: '1.10',
			span: { start: { line: 1, column: 4, offset: 3 }, end: { line: 1, column: 8, offset: 7 } } }])
	})
})
