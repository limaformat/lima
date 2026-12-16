import { DOCUMENT_BYTES, RESULT_NODES } from '../src/limits.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../src/api.ts'
import { readDocument } from '../src/block.ts'
import { evaluate } from '../src/evaluate.ts'
import { copyPartials } from '../src/partials.ts'
import { reader } from '../src/reader.ts'
import { checkResult, type Insertion } from '../src/result.ts'
import { scanTokens } from '../src/tokens.ts'
import { mapping, native, sequence } from '../src/value.ts'

test('repeated insertions complete a wide partial once at the same edge budget', () => {
	const width = 64
	const copies = 16
	const ctx = reader({ strict: true, references: true })
	const partials = copyPartials(ctx, { p: Array.from({ length: width }, () => ({})) })
	const { root } = readDocument(Array.from({ length: copies }, (_, i) => `k${i}: $(p)`).join('\n'), ctx)
	const before = ctx.nextId
	const result = evaluate(root, partials, ctx)
	assert.equal(result.kind, 'mapping')
	// Count internal allocations, with room for two nodes per distinct
	// collection and insertion. Rebuilding each copy costs width * copies.
	assert.ok(ctx.nextId - before <= 2 * (width + copies + 2))
})

test('recovery checks the length of a retained spelling before joining the string', () => {
	const join = Array.prototype.join
	const fill = 'x'.repeat(16384)
	let joinedOverflow = false
	try {
		Array.prototype.join = function (separator) {
			if (separator === '' && this.includes(fill) && this.includes('${missing}')) joinedOverflow = true
			return join.call(this, separator)
		}
		assert.throws(() => parse('v: $(p)${missing}', { partials: { p: fill }, strict: false }),
			{ code: 'RESOURCE_LIMIT', line: 1, column: 4, token: '$(p)' })
	} finally {
		Array.prototype.join = join
	}
	assert.equal(joinedOverflow, false)
})

test('checking the logical size of repeated copies visits their backing collection once', () => {
	const ids = { nextId: 0, containerCount: 0 }
	const source = mapping(ids)
	source.entries.leaf = mapping(ids)
	let scans = 0
	source.entries = new Proxy(source.entries, {
		ownKeys(entries) { scans++; return Reflect.ownKeys(entries) },
	})
	const root = sequence(ids)
	const insertions = new Map<number, Insertion>()
	const text = '$(p)'
	const [site] = scanTokens(text, { text, number: 1, indent: 0, contentStart: 0, offset: 0 }, 0)
	for (let i = 0; i < 16; i++) {
		const copy = { ...source, id: ids.nextId++ }
		root.items.push(copy)
		insertions.set(copy.id, { site, source, participant: site })
	}
	checkResult(root, insertions)
	assert.equal(scans, 1)
})

test('cycles stop the repeated demand before spending the remaining edge budget', () => {
	const ctx = reader({ strict: false, references: true })
	const { root } = readDocument('alias: ${alias}\nfield: ${alias.x}', ctx)
	const alias = root.entries.alias
	assert.ok(alias.kind === 'string' && alias.tokens?.length === 1)
	const token = alias.tokens[0]
	let lookups = 0
	token.path = new Proxy(token.path, {
		get(path, key, receiver) {
			if (key === '0') lookups++
			return Reflect.get(path, key, receiver)
		},
	})
	const result = evaluate(root, mapping(ctx), ctx)
	assert.deepEqual(native(result), { __proto__: null, alias: '${alias}', field: '${alias.x}' })
	// One demand completes the alias in place. The other needs its outer kind
	// to select a field. Each encounters itself before a second lookup.
	assert.ok(lookups <= 2, `looked up the self alias ${lookups} times`)
})

test('an unexpanded document fits the result-node budget', () => {
	assert.ok(RESULT_NODES >= DOCUMENT_BYTES)
})
