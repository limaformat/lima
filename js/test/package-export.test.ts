import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parse, parseCore, parseReferences, splitFrontMatter } from '@limaformat/lima'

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
})
