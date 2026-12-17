// Open without truncating, compare the contents through the same handle, then write in place.
import { open } from 'node:fs/promises'
import { reasonOf } from './files.ts'
import { readText } from './read.ts'

export async function replaceFile(path: string, text: string, original: string, openFile = open): Promise<void> {
	const file = await openFile(path, 'r+')
	let written = 0
	try {
		try {
			if (await readText(file) !== original) throw new Error('file changed while fixing it')
			const bytes = Buffer.from(text)
			// The content check leaves the new handle at byte zero. A short write advances it by bytesWritten.
			while (written < bytes.length) {
				const { bytesWritten } = await file.write(bytes, written, bytes.length - written)
				if (!bytesWritten) throw new Error('file write made no progress')
				written += bytesWritten
			}
			if (bytes.length < Buffer.byteLength(original)) await file.truncate(bytes.length)
		} finally {
			await file.close()
		}
	} catch (error) {
		if (!written) throw error
		throw new Error(`${reasonOf(error)}. The file may now be partly written and should be restored from version control`, { cause: error })
	}
}
