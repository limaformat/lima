// The text of a file. A Markdown file is read whole. The bound is on the file: the reader bounds the front matter
// itself (Lima §7).
import { createReadStream } from 'node:fs'

export const MAXIMUM_FILE_BYTES = 128 * 1024 * 1024

/**
 * Read a file as UTF-8. A byte order mark stays in the text, for the splitter passes over one and counts it in a
 * column. A file that is too large or that is not UTF-8 is an error whose message says so, as is one that cannot be
 * read.
 *
 * The file is opened once, and what is read decides: the size that the file system gives for a file says nothing of
 * one that grows, or of one that has no size. `end` is the offset of the last byte that the stream reads, so one byte
 * beyond the maximum is the most that is ever read, and a file that has that byte is too large.
 */
export async function readText(path: string): Promise<string> {
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
	let text = ''
	let size = 0
	for await (const chunk of createReadStream(path, { end: MAXIMUM_FILE_BYTES })) {
		size += chunk.length
		if (size > MAXIMUM_FILE_BYTES) throw new Error('is larger than 128 MiB')
		text += decoded(decoder, chunk)
	}
	return text + decoded(decoder)
}

// Without bytes, the decoder ends the text: a character that the last bytes began is not UTF-8.
function decoded(decoder: TextDecoder, bytes?: Uint8Array): string {
	try {
		return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode()
	} catch {
		throw new Error('is not valid UTF-8')
	}
}
