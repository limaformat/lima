import { readFileSync } from 'node:fs'
import { LimaError } from '../errors.ts'

export function readLima(path: string, parseText: (text: string) => unknown): unknown {
	try {
		const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
		return parseText(text)
	} catch (cause) {
		const location = [path]
		if (cause instanceof LimaError) {
			if (cause.line !== undefined) location.push(String(cause.line))
			if (cause.column !== undefined) location.push(String(cause.column))
		}
		const message = cause instanceof Error ? cause.message : String(cause)
		throw new Error(`${location.join(':')}: ${message}`, { cause })
	}
}
