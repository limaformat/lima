import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mapCaseFiles } from '../src/case-files.ts'

test('fixture reads overlap in bounded batches and return in input order', async () => {
	const files = Array.from({ length: 64 }, (_, i) => String(i))
	let active = 0
	let peak = 0
	const completed: string[] = []
	const values = await mapCaseFiles(files, async file => {
		active++
		peak = Math.max(peak, active)
		await Promise.resolve()
		if (file === files[0]) await Promise.resolve()
		completed.push(file)
		active--
		return file
	})
	assert.ok(peak > 1 && peak < files.length)
	assert.notDeepEqual(completed, files)
	assert.deepEqual(values, files)
})

test('the first failing file in input order determines the error', async () => {
	const first = new Error('first file')
	await assert.rejects(mapCaseFiles(['first', 'second'], async file => {
		if (file === 'second') throw new Error('second file')
		await Promise.resolve()
		throw first
	}), error => error === first)
})
