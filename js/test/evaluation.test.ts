import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../src/index.ts'
import { documentBytes, unicodeBytes } from '../src/document.ts'
import { copyPartials } from '../src/partials.ts'
import { readDocument } from '../src/block.ts'
import { evaluate } from '../src/evaluate.ts'
import { reader } from '../src/reader.ts'
import type { Value } from '../src/value.ts'

test('repeated interpolation scans each array and budget and renders each backing array once', () => {
	const label = 'Tags ${tags} / ${alias} / ${other}'
	const input = ['tags: [red, blue]', 'alias: ${tags}', 'other: ${tags}',
		...Array.from({ length: 32 }, (_, i) => 'label' + i + ': ' + label)].join('\n')
	const ctx = reader({ strict: true, references: true })
	const { root } = readDocument(input, ctx)
	const tags = root.entries.tags
	assert.equal(tags.kind, 'array')
	let scans = 0, renders = 0
	const some = tags.items.some.bind(tags.items)
	tags.items.some = (...args) => {
		scans++
		return some(...args)
	}
	// Each render reads the spelling of the first element, which has no references of its own.
	const first = tags.items[0]
	assert.equal(first.kind, 'string')
	const spelling = first.value
	Object.defineProperty(first, 'value', { get() { renders++; return spelling } })

	const result = evaluate(root, copyPartials(ctx, {}), ctx)
	assert.equal(result.kind, 'mapping')
	const last = result.entries.label31
	assert.equal(last.kind, 'string')
	assert.equal(last.value, 'Tags red, blue / red, blue / red, blue')
	// A direct use and a use through an alias have different budgets. Both aliases share their completed items.
	assert.deepEqual({ scans, renders }, { scans: 2, renders: 2 })
})

test('a cycle still examines required siblings for a blocking hard failure', () => {
	for (const prefix of ['', 'copy: ${c}\n']) {
		const input = prefix + 'c: ${d} ${m}\nd: ${c}\nm: {}'
		for (const strict of [true, false]) assert.throws(() => parse(input, { strict }), {
			code: 'INVALID_INTERPOLATION', token: '${m}', column: 9, line: prefix ? 2 : 1,
		})
	}
})

// Independent scalar-graph oracle. Walk each path in isolation, using
// source names as the visited set. Vary order, cycles, misses and fan-in.
test('pure scalar chains agree with independent path walks', () => {
	const keys = ['a', 'b', 'c', 'd', 'e']
	const choices = ['literal', 'absent', ...keys]
	for (let graph = 0; graph < choices.length ** keys.length; graph++) {
		const targets = keys.map((_, i) => choices[Math.floor(graph / choices.length ** i) % choices.length])
		const token = (name: string) => '${' + name + '}'
		const lines = targets.map((target, i) => keys[i] + ': ' + (target === 'literal' ? target : token(target)))
		const expected = Object.create(null)
		let firstMissing = -1
		for (let i = 0; i < keys.length; i++) {
			let name = keys[i]
			const seen = new Set<string>()
			while (keys.includes(name) && seen.size <= 8 && !seen.has(name)) {
				seen.add(name)
				name = targets[keys.indexOf(name)]
			}
			expected[keys[i]] = name === 'literal' ? name : token(targets[i])
			if (name !== 'literal' && firstMissing < 0) firstMissing = i
		}
		const input = lines.join('\n')
		assert.deepEqual(parse(input, { strict: false }), expected, input)
		if (firstMissing < 0) assert.deepEqual(parse(input), expected, input)
		else assert.throws(() => parse(input), { code: 'UNRESOLVED_REFERENCE', line: firstMissing + 1, column: 4 }, input)
	}
})

test('block interpolation keeps source slices and diagnostic columns across supplementary characters', () => {
	const input = '𐐀: yes\ns: |\n  🌱\n  ^^🌳 ${𐐀} 🌲 ${absent}!'
	assert.equal(parse(input, { strict: false }).s, '🌱 🌳 yes 🌲 ${absent}!\n')
	assert.throws(() => parse(input), { code: 'UNRESOLVED_REFERENCE', line: 4, column: 14, token: '${absent}' })
})

test('an unknown escape reports and retains the entire supplementary character', () => {
	const input = 's: ["a\\🌱,b", 𐐀#x] # end'
	assert.deepEqual(parse(input, { strict: false }).s, ['a\\🌱,b', '𐐀#x'])
	assert.throws(() => parse(input), { code: 'INVALID_ESCAPE', message: /invalid escape: "\\\\🌱"/ })
})

test('cached top-level keys and nested keys use the same boundaries and decoding', () => {
	for (const entry of ['"a:b" : 1', "'it''s': ok", '𐐀:🌱: text', 'a:b: [1, 2]', 'name:', '"a\\u0062": x']) {
		const root = parse(entry, { strict: false })
		const { wrap } = parse('wrap:\n  ' + entry + '\n  tail: ok', { strict: false })
		assert.deepEqual({ ...root, tail: 'ok' }, { ...wrap as object }, entry)
	}
})

test('ASCII document sizes agree with the general UTF-8 count', () => {
	const ascii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).join('')
	const ctx = reader({ strict: true, references: false })
	for (const text of ['', ascii, ascii.repeat(512), ascii.repeat(512) + 'x'])
		assert.equal(documentBytes(text, ctx), unicodeBytes(text, ctx))
})

test('document instants and supplied UTC text agree across leap years and the epoch', () => {
	for (const year of ['0001', '0099', '1600', '1900', '1969', '1970', '2000', '9999']) {
		for (const monthDay of ['01-01', '02-28', '03-01', '12-31']) {
			const utc = year + '-' + monthDay + 'T23:59:59Z'
			const d = new Date(utc)
			assert.deepEqual(parse('d: ' + utc).d, d)
			assert.equal(parse('s: at $(d)', { partials: { d } }).s, 'at ' + utc)
		}
	}
})

test('strict candidates and blocked cycles agree with independent walks from each token', () => {
	const keys = ['a', 'b', 'c']
	for (let graph = 0; graph < 27; graph++) {
		const targets = keys.map((_, i) => Math.floor(graph / 3 ** i) % 3)
		for (let mask = 0; mask < 8; mask++) {
			const fails = (i: number) => (mask & (1 << i)) !== 0
			const lines = targets.map((target, i) => keys[i] + ': ${' + keys[target] + '}' + (fails(i) ? ' ${m}' : ''))
			const input = [...lines, 'm: {}'].join('\n')
			for (const strict of [true, false]) {
				let expected
				for (const [i, target] of targets.entries()) {
					const seen = new Set<number>()
					let j = target
					while (!seen.has(j) && !fails(j)) {
						seen.add(j)
						j = targets[j]
					}
					if (strict && !fails(j)) {
						expected = { code: 'UNRESOLVED_REFERENCE', line: i + 1, column: 4, token: '${' + keys[target] + '}' }
						break
					}
					if (fails(i)) {
						expected = { code: 'INVALID_INTERPOLATION', line: i + 1, column: 9, token: '${m}' }
						break
					}
				}
				if (expected) assert.throws(() => parse(input, { strict }), expected, input)
				else assert.deepEqual(Object.values(parse(input, { strict })).slice(0, 3), targets.map(j => '${' + keys[j] + '}'))
			}
		}
	}
})

test("a blocked spelling contributes no text even beyond the caller's edge budget", () => {
	const chain = Array.from({ length: 8 }, (_, i) => 'a' + i + ': ${a' + (i + 1) + '}')
	const input = ['x: $(p)${a0}', ...chain, 'a8: see ${m}', 'm: {}'].join('\n')
	for (const strict of [true, false]) assert.throws(() => parse(input, { strict, partials: { p: 'x'.repeat(16384) } }),
		{ code: 'INVALID_INTERPOLATION', token: '${m}', line: 10, column: 9 })
})

test('a hard failure in a cycle blocks a spelling that would otherwise overflow', () => {
	const input = 'x: $(p)${y}\ny: ${x} ${m}\nm: {}'
	for (const strict of [true, false]) assert.throws(() => parse(input, { strict, partials: { p: 'x'.repeat(16384) } }),
		{ code: 'INVALID_INTERPOLATION', token: '${m}', line: 2, column: 9 })
})

test('node IDs distinguish nulls and insertion roots across a single call', () => {
	const ctx = reader({ strict: true, references: true })
	const partials = copyPartials(ctx, { p: { n: null } })
	const { root } = readDocument('a: [null, null]\nb: $(p)\nc: ${b}', ctx)
	const result = evaluate(root, partials, ctx)
	const seen = new Map<number, Value>()
	function visit(v: Value) {
		assert.ok(Number.isInteger(v.id) && v.id >= 0 && v.id < ctx.nextId)
		if (seen.has(v.id)) assert.equal(seen.get(v.id), v)
		seen.set(v.id, v)
		if (v.kind === 'array') v.items.forEach(visit)
		if (v.kind === 'mapping') Object.values(v.entries).forEach(visit)
	}
	for (const tree of [partials, root, result]) visit(tree)
	assert.ok(result.kind === 'mapping' && result.entries.a.kind === 'array')
	const [first, second] = result.entries.a.items
	assert.notEqual(first.id, second.id)
	assert.notEqual(result.entries.b.id, result.entries.c.id)
})

test('recovery length is decided at the required definition before its caller', () => {
	const input = 'a: $(p)${b}\nb: $(p)${missing}'
	const partials = { p: 'x'.repeat(16384) }
	assert.throws(() => parse(input, { partials }), { code: 'UNRESOLVED_REFERENCE', line: 1, column: 8, token: '${b}' })
	assert.throws(() => parse(input, { partials, strict: false }), { code: 'RESOURCE_LIMIT', line: 2, column: 4, token: '$(p)' })
})
