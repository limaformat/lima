import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../src/index.ts'

test('a cycle still examines required siblings for a blocking hard failure', () => {
	for (const prefix of ['', 'copy: ${c}\n']) {
		const input = prefix + 'c: ${d} ${m}\nd: ${c}\nm: {}'
		for (const strict of [true, false]) assert.throws(() => parse(input, { strict }), {
			code: 'INVALID_INTERPOLATION', token: '${m}', column: 9, line: prefix ? 2 : 1,
		})
	}
})

test('insertion attribution follows an alias used only to expose a mapping', () => {
	const input = 'through: ${data}\ndata:\n  part: $(p)\nwrapper:\n  middle:\n    child: ${through.part}'
	let p: object = {}
	for (let i = 1; i < 15; i++) p = { k: p }
	assert.throws(() => parse(input, { partials: { p } }), {
		code: 'RESOURCE_LIMIT', token: '${data}', line: 1, column: 10,
	})
})

test('only non-strict recovery contributes an unresolved spelling to length', () => {
	const input = 'x: $(p)${missing}'
	const partials = { p: 'x'.repeat(16384) }
	assert.throws(() => parse(input, { partials }), { code: 'UNRESOLVED_REFERENCE', token: '${missing}' })
	assert.throws(() => parse(input, { partials, strict: false }), { code: 'RESOURCE_LIMIT', token: '$(p)' })
})

// Independent scalar-graph oracle. Walk each path in isolation, using
// source names as the visited set. Vary order, cycles, misses and fan-in.
test('pure scalar chains agree with independent path walks', () => {
	const keys = ['a', 'b', 'c', 'd']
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
			while (keys.includes(name) && seen.size <= 3 && !seen.has(name)) {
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
	assert.equal(parse(input, { strict: false }).s, '🌱 🌳 yes 🌲 ${absent}!')
	assert.throws(() => parse(input), { code: 'UNRESOLVED_REFERENCE', line: 4, column: 14, token: '${absent}' })
})

test('an unknown escape consumes one whole character before a protected flow comma', () => {
	const input = 's: ["a\\🌱,b", 𐐀#x] # end'
	assert.deepEqual(parse(input, { strict: false }).s, ['a\\🌱,b', '𐐀#x'])
	assert.throws(() => parse(input), { code: 'INVALID_ESCAPE', message: /invalid escape \\🌱/ })
})
