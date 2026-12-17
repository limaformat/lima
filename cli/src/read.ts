// The text of a file. A Markdown file is read whole. The bound is on the file: the reader bounds the front matter
// itself (Lima §7).
import { open, type FileHandle } from 'node:fs/promises'

export const MAXIMUM_FILE_BYTES = 128 * 1024 * 1024

/**
 * Read a file as UTF-8. A byte order mark stays in the text, for the splitter passes over one and counts it in a
 * column. A file that is too large or that is not UTF-8 is an error whose message says so, as is one that cannot be
 * read.
 *
 * The file is opened once, and what is read decides: the size that the file system gives for a file says nothing of
 * one that grows, or of one that has no size. Read at most one byte beyond the maximum.
 * A caller supplying a handle owns it and keeps its current position.
 */
export async function readText(source: string | FileHandle): Promise<string> {
	const ownsHandle = typeof source === 'string'
	const file = ownsHandle ? await open(source, 'r') : source
	try {
		const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
		const buffer = Buffer.allocUnsafe(64 * 1024)
		let text = '', size = 0
		for (;;) {
			const length = Math.min(buffer.length, MAXIMUM_FILE_BYTES + 1 - size)
			const { bytesRead } = await file.read(buffer, 0, length, ownsHandle ? null : size)
			if (!bytesRead) return text + decoded(decoder)
			size += bytesRead
			if (size > MAXIMUM_FILE_BYTES) throw new Error('is larger than 128 MiB')
			text += decoded(decoder, buffer.subarray(0, bytesRead))
		}
	} finally {
		if (ownsHandle) await file.close()
	}
}

// Without bytes, the decoder ends the text: a character that the last bytes began is not UTF-8.
function decoded(decoder: TextDecoder, bytes?: Uint8Array): string {
	try {
		return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode()
	} catch {
		throw new Error('is not valid UTF-8')
	}
}
