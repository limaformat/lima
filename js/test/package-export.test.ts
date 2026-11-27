import { describe, it, expect } from 'bun:test'
import { parse, parseCore, parseReferences } from '@limaformat/lima'

describe('package export', () => {
	it('exports parseCore, parseReferences and parse as functions', () => {
		expect(typeof parseCore).toBe('function')
		expect(typeof parseReferences).toBe('function')
		expect(typeof parse).toBe('function')
	})

	it('parses a document through the published entry point', () => {
		expect(parse('title: Hello\ncopy: ${title}')).toEqual({ title: 'Hello', copy: 'Hello' })
	})

	it('parseCore is reference-unaware, matching the src implementation (Appendix B)', () => {
		expect(parseCore('a: ($b)\nb: value')).toEqual({ a: '($b)', b: 'value' })
	})
})
