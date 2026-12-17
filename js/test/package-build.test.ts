import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript-classic'

test('built package modules use no JSON imports', () => {
	const dist = join(import.meta.dirname, '..', 'dist')
	for (const file of readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
		if (!/\.[cm]?[jt]s$/.test(file)) continue
		const source = readFileSync(join(dist, file), 'utf8')
		const { importedFiles } = ts.preProcessFile(source, true, true)
		for (const { fileName } of importedFiles)
			assert.doesNotMatch(fileName, /\.json(?:[?#]|$)/i, `${file} imports ${fileName}`)
	}
})
