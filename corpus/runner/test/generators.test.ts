import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { runGenerator, IMPLEMENTED } from '../src/generators/index.ts'

describe('repeated-scalar', () => {
	it('repeats codePoint length times after "key: "', () => {
		const result = runGenerator('repeated-scalar', { key: 'value', codePoint: 'x', length: '5' })
		assert.strictEqual(result.input, 'value: xxxxx')
		assert.strictEqual(result.partials, undefined)
	})

	it('generates one code point above the Lima 2.0 scalar limit', () => {
		const result = runGenerator('repeated-scalar', { key: 'value', codePoint: 'x', length: '16385' })
		assert.strictEqual(result.input, 'value: ' + 'x'.repeat(16385))
	})

	it('is deterministic', () => {
		const params = { key: 'k', codePoint: 'y', length: '10' }
		assert.deepStrictEqual(runGenerator('repeated-scalar', params), runGenerator('repeated-scalar', params))
	})
})

describe('document-bytes', () => {
	it('produces a document of exactly the requested byte length', () => {
		const result = runGenerator('document-bytes', { length: '20' })
		assert.strictEqual(new TextEncoder().encode(result.input).length, 20)
		assert.strictEqual(result.input.startsWith('k0: '), true)
	})

	it('supports a custom fill code point', () => {
		const result = runGenerator('document-bytes', { length: '13', fillCodePoint: 'z' })
		assert.strictEqual(new TextEncoder().encode(result.input).length, 13)
		assert.strictEqual(result.input, 'k0: ' + 'z'.repeat(9))
	})

	it('throws when length is smaller than the smallest possible line', () => {
		assert.throws(() => runGenerator('document-bytes', { length: '1' }))
	})

	it('splits large documents across multiple keys, staying under the scalar-length limit', () => {
		for (const length of [65536, 65537]) {
			const result = runGenerator('document-bytes', { length: String(length) })
			assert.strictEqual(new TextEncoder().encode(result.input).length, length)
			const lines = result.input.split('\n')
			for (const line of lines) {
				const value = line.slice(line.indexOf(': ') + 2)
				assert.ok(value.length < 16384) // Core §9 scalar-length limit
			}
			assert.ok(lines.length < 128) // Core §9 top-level-entry limit
		}
	})

	it('produces distinct, sequentially numbered top-level keys', () => {
		const result = runGenerator('document-bytes', { length: '65536' })
		const keys = result.input.split('\n').map((line) => line.slice(0, line.indexOf(':')))
		assert.deepStrictEqual(keys, keys.map((_, i) => `k${i}`))
		assert.strictEqual(new Set(keys).size, keys.length)
	})
})

describe('nested-mappings', () => {
	it('produces a flat document at depth 0', () => {
		assert.strictEqual(runGenerator('nested-mappings', { depth: '0' }).input, 'k: v')
	})

	it('produces one nested level at depth 1', () => {
		assert.strictEqual(runGenerator('nested-mappings', { depth: '1' }).input, 'k:\n  k: v')
	})

	it('produces the exact line count for depth N', () => {
		const result = runGenerator('nested-mappings', { depth: '16' })
		assert.strictEqual(result.input.split('\n').length, 17)
	})
})

describe('repeated-key', () => {
	it('produces count distinct top-level keys', () => {
		const result = runGenerator('repeated-key', { count: '3', keyPrefix: 'k', value: 'v' })
		assert.strictEqual(result.input, 'k0: v\nk1: v\nk2: v')
	})

	it('produces exactly count lines', () => {
		const result = runGenerator('repeated-key', { count: '128' })
		assert.strictEqual(result.input.split('\n').length, 128)
	})
})

describe('partial-count', () => {
	it('produces count distinct partial names with an empty document', () => {
		const result = runGenerator('partial-count', { count: '3' })
		assert.strictEqual(result.input, '')
		assert.deepStrictEqual(result.partials, { p0: 'v', p1: 'v', p2: 'v' })
	})

	it('supports a custom name prefix', () => {
		const result = runGenerator('partial-count', { count: '2', namePrefix: 'name' })
		assert.deepStrictEqual(Object.keys(result.partials!), ['name0', 'name1'])
	})

	it('produces exactly count partial names', () => {
		const result = runGenerator('partial-count', { count: '128' })
		assert.strictEqual(Object.keys(result.partials!).length, 128)
	})
})

describe('partial-node-tree', () => {
	it('produces a single partial with exactly totalNodes nodes', () => {
		// nodeCount(array) = 1 + sum(nodeCount(element)); array of N-1 scalars.
		const result = runGenerator('partial-node-tree', { totalNodes: '10' })
		const [value] = Object.values(result.partials!) as unknown[][]
		assert.strictEqual(value.length, 9)
		// Each element is the float 1, as a fixture writes it.
		assert.deepStrictEqual(value[0], { $type: 'float', value: '1.0' })
	})

	it('uses a custom partial name', () => {
		const result = runGenerator('partial-node-tree', { totalNodes: '5', partialName: 'tree' })
		assert.deepStrictEqual(Object.keys(result.partials!), ['tree'])
	})

	it('produces exactly 4,096 nodes for the References §6.2 boundary', () => {
		const result = runGenerator('partial-node-tree', { totalNodes: '4096' })
		const [value] = Object.values(result.partials!) as unknown[][]
		assert.strictEqual(1 + value.length, 4096)
	})
})

describe('result-node-expansion', () => {
	it('produces topLevelKeys references to the same partial', () => {
		const result = runGenerator('result-node-expansion', { topLevelKeys: '3', partialNodes: '5' })
		assert.strictEqual(result.input, 'k0: $(big)\nk1: $(big)\nk2: $(big)')
		const [value] = Object.values(result.partials!) as unknown[][]
		assert.strictEqual(1 + value.length, 5)
	})

	it('supports custom key prefix and partial name', () => {
		const result = runGenerator('result-node-expansion', {
			topLevelKeys: '2',
			partialNodes: '3',
			keyPrefix: 'item',
			partialName: 'shared',
		})
		assert.strictEqual(result.input, 'item0: $(shared)\nitem1: $(shared)')
		assert.deepStrictEqual(Object.keys(result.partials!), ['shared'])
	})

	it('accepts the explicit syntax used by the Lima 2.0 fixture', () => {
		const generated = runGenerator('result-node-expansion', {
			topLevelKeys: '2',
			partialNodes: '2',
			partialName: 'shared',
			referenceSyntax: '2.0',
		})
		assert.strictEqual(generated.input, 'k0: $(shared)\nk1: $(shared)')
	})

	it('rejects References 1.0 partial syntax', () => {
		assert.throws(() => runGenerator('result-node-expansion', {
			topLevelKeys: '2',
			partialNodes: '2',
			referenceSyntax: '1.0',
		}), { message: /referenceSyntax/ })
	})
})

describe('generator dispatch', () => {
	it('exposes all seven generator names from the schema as implemented', () => {
		assert.deepStrictEqual(Object.keys(IMPLEMENTED).sort(), [
				'document-bytes',
				'nested-mappings',
				'repeated-key',
				'repeated-scalar',
				'partial-count',
				'partial-node-tree',
				'result-node-expansion',
			].sort())
	})

	it('throws for a completely unknown generator name', () => {
		assert.throws(() => runGenerator('does-not-exist', {}), { message: /unknown/ })
	})

	// A fixture holds no JSON number: an integer parameter is its decimal spelling, read by the decoder of fixture.ts.
	it('reads an integer parameter by its spelling and within its bound', () => {
		for (const length of [5, '5.0', '5e0', '05', '-0', '0', '131073'])
			assert.throws(() => runGenerator('repeated-scalar', { codePoint: 'x', length }), { message: /generator parameter "length"/ }, String(length))
		assert.strictEqual(runGenerator('nested-mappings', { depth: '256' }).input.split('\n').length, 257)
		assert.throws(() => runGenerator('nested-mappings', { depth: '257' }), { message: /generator parameter "depth": "257" is not .* from 0 to 256/ })
	})
})
