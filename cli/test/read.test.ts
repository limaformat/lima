import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { MAXIMUM_FILE_BYTES, readText } from '../src/read.ts'
import { inTree } from './run.ts'

const codePoints = (text: string) => Array.from(text, character => character.codePointAt(0))

describe('the text of a file', () => {
	test('is its bytes as UTF-8, with a byte order mark at its start', async () => {
		await inTree({ 'a.md': new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80]), 'empty.md': '' }, async root => {
			assert.deepStrictEqual(codePoints(await readText(join(root, 'a.md'))), [0xfeff, 0x61, 0xe9, 0x1f600])
			assert.strictEqual(await readText(join(root, 'empty.md')), '')
		})
	})

	// A file is read in pieces, and a character can lie across two of them wherever a piece ends.
	test('has each character once, wherever the file is read in pieces', async () => {
		const files = Object.fromEntries([65533, 65534, 65535, 65536, 131071].map(before => [`${before}.md`, 'a'.repeat(before) + '😀é']))
		await inTree(files, async root => {
			for (const [name, content] of Object.entries(files)) assert.ok(await readText(join(root, name)) === content, name)
		})
	})

	test('is refused where the bytes are not UTF-8, also at the end of the file and where a piece ends', async () => {
		const prefix = new Uint8Array(65535).fill(0x61)
		await inTree({
			'lone.md': new Uint8Array([0x61, 0x80, 0x61]),
			'cut.md': new Uint8Array([0x61, 0xf0, 0x9f, 0x98]),
			'cut-late.md': new Uint8Array([...prefix, 0xf0, 0x9f, 0x98]),
			'wrong-late.md': new Uint8Array([...prefix, 0xf0, 0x61, 0x61, 0x61]),
		}, async root => {
			for (const name of ['lone.md', 'cut.md', 'cut-late.md', 'wrong-late.md'])
				await assert.rejects(readText(join(root, name)), { message: 'is not valid UTF-8' }, name)
		})
	})

	test('is all of a file of 128 MiB, and a file with one byte more is too large', async () => {
		assert.strictEqual(MAXIMUM_FILE_BYTES, 128 * 1024 * 1024)
		await inTree({ 'most.md': 'a', 'more.md': 'a' }, async root => {
			// A file that is extended has no bytes written: the two cost a moment, and on most systems no space.
			truncateSync(join(root, 'most.md'), MAXIMUM_FILE_BYTES)
			truncateSync(join(root, 'more.md'), MAXIMUM_FILE_BYTES + 1)
			assert.strictEqual((await readText(join(root, 'most.md'))).length, MAXIMUM_FILE_BYTES)
			await assert.rejects(readText(join(root, 'more.md')), { message: 'is larger than 128 MiB' })
		})
	})

	// The file system gives no size for such a file, and a reading that went by a size would never end. This one ends
	// at one byte beyond the maximum, as it does for a file that grows while it is read.
	const endless = '/dev/zero'
	const noEndlessFile = !existsSync(endless) && 'this system has no file without an end'
	test('is too large for a file without an end, of which no more is read', { skip: noEndlessFile }, async () => {
		await assert.rejects(readText(endless), { message: 'is larger than 128 MiB' })
	})

	test('is refused for a file that is not there, with the reason of the system', async () => {
		await inTree({}, async root => {
			await assert.rejects(readText(join(root, 'absent.md')), { code: 'ENOENT' })
		})
	})
})
