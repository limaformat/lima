import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { inspectCore, parse, parseCore, parseReferences, splitFrontMatter } from '@limaformat/lima'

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

	it('inspects a document with the places of its diagnostics and scalars', () => {
		assert.deepStrictEqual(inspectCore('a: 1.10\na: [[]]'), {
			diagnostics: [
				{ code: 'DUPLICATE_KEY', line: 2, key: 'a', message: 'Lima: duplicate key: "a" at line 2',
					severity: 'warning', position: { line: 2, column: 1, offset: 8 } },
				{ code: 'INVALID_FLOW_SYNTAX', line: 2, message: 'Lima: forbidden nested collection: "[]" at line 2',
					severity: 'error', position: { line: 2, column: 5, offset: 12 } },
			],
			scalars: [],
		})
		assert.deepStrictEqual(inspectCore('a: 1.10').scalars, [{ path: ['a'], kind: 'float', spelling: '1.10',
			span: { start: { line: 1, column: 4, offset: 3 }, end: { line: 1, column: 8, offset: 7 } } }])
	})
})
