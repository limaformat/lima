import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { UNICODE_KEY_RANGES } from '../src/unicode-key-table.ts'

const tables = [
	['rust/src/unicode_key_table.rs', /UNICODE_KEY_RANGES: &\[u32\] = &\[([^\]]*)\];/],
	['go/unicode_key_table.go', /unicodeKeyRanges = \[\.\.\.\]uint32\{([^}]*)\}/],
	['python/src/limaformat/unicode_key_table.py', /UNICODE_KEY_RANGES = \(([^)]*)\)/],
] as const

for (const [path, declaration] of tables) {
	test(`${path} contains the same Unicode key ranges as TypeScript`, () => {
		const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
		const data = declaration.exec(source)?.[1]?.trim()
		if (!data) throw new Error(`Cannot read the Unicode key table in ${path}`)
		const values = data.replace(/,$/, '').split(',').map((entry) => {
			const literal = entry.trim()
			if (!/^0x[0-9a-f]+$/i.test(literal)) {
				throw new Error(`Expected a generated hex literal in ${path}, found "${literal}"`)
			}
			return Number(literal)
		})
		assert.deepStrictEqual(values, Array.from(UNICODE_KEY_RANGES))
	})
}
