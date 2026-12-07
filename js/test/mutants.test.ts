import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inventory, guardLoops } from '../scripts/mutants.ts'

test('mutant offsets select executable syntax across CRLF and supplementary characters', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-inventory-'))
	try {
		const source = "// x <= 1 && y\r\ntype T = '||' | '!'\r\nconst x = '🌱 + 1'; if (!x || x.length < 1) log(x)"
		writeFileSync(join(directory, 'example.ts'), source)
		writeFileSync(join(directory, 'types.d.ts'), 'declare const LIMIT: 1')
		const { mutants } = inventory(directory)
		assert.deepEqual(mutants.map(m => [source.slice(m.start, m.end), m.after]).sort(), [
			['!x', '(x)'], ['||', '&&'], ['<', '<='], ['log(x)', '{}'],
		].sort())
		writeFileSync(join(directory, 'example.ts'), source.replaceAll('\r\n', '\n'))
		assert.deepEqual(inventory(directory).mutants.map(m => m.id), mutants.map(m => m.id))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('loop counters preserve unbraced nested control flow and restart on each invocation', async () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-loops-'))
	try {
		const file = join(directory, 'loops.mjs')
		writeFileSync(file, guardLoops('loops.ts', `
			export function count(rows, columns) {
				let cells = 0
				if (rows) for (let r = 0; r < rows; r++)
					for (let c = 0; c < columns; c++) cells++
				else cells = -1
				return cells
			}`))
		const { count } = await import(pathToFileURL(file).href)
		assert.equal(count(0, 0), -1)
		assert.equal(count(512, 512), 512 * 512)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})
