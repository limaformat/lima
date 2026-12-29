import { fields, responseProblem, type Request, type Response, type WireDiagnostic } from './protocol.ts'
import { stringOf, type Tagged } from './wire.ts'

export type Path = (string | number)[]
interface Place { kind: string; path: Path }

export function outcomeName(response: Response): string {
	if ('error' in response) return `error/${response.error.code}`
	if ('result' in response) return 'result'
	if ('callError' in response) return 'callError'
	return 'exception'
}

// Compare members by name and items by index. Only the types at the differing place enter the signature.
function valueDifference(a: Tagged | undefined, b: Tagged | undefined, path: Path): Place | undefined {
	if (a?.type === 'mapping' && b?.type === 'mapping') {
		const members = (pairs: typeof a.value) => new Map(pairs.map(([key, member]) => [stringOf(key), member]))
		const left = members(a.value), right = members(b.value)
		for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
			const place = valueDifference(left.get(key), right.get(key), [...path, key])
			if (place) return place
		}
	} else if (a?.type === 'sequence' && b?.type === 'sequence') {
		for (let i = 0; i < Math.max(a.value.length, b.value.length); i++) {
			const place = valueDifference(a.value[i], b.value[i], [...path, i])
			if (place) return place
		}
	} else if (!a || !b || a.type !== b.type || 'value' in a && 'value' in b && !Object.is(a.value, b.value)) {
		return { kind: `result/${a?.type ?? 'missing'}/${b?.type ?? 'missing'}`, path }
	}
}

function diagnosticField(a: WireDiagnostic, b: WireDiagnostic) {
	const left = fields(a), right = fields(b)
	const keys = Object.keys({ ...left, ...right }).sort() as (keyof typeof left)[]
	return keys.find(key => left[key] !== right[key])
}

function replyDifference(a: Response, b: Response): Place | undefined {
	if ('exception' in a || 'exception' in b) return { kind: 'exception', path: ['exception'] }
	if ('result' in a && 'result' in b) {
		const place = valueDifference(a.result, b.result, ['result'])
		if (place) return place
	} else if ('error' in a && 'error' in b) {
		const field = diagnosticField(a.error, b.error)
		if (field) return { kind: `error/${field}`, path: ['error', field] }
	} else if (!('callError' in a && 'callError' in b)) return { kind: 'outcome', path: ['outcome'] }
	for (let i = 0; i < Math.max(a.warnings.length, b.warnings.length); i++) {
		if (!a.warnings[i] || !b.warnings[i]) return { kind: 'warnings/missing', path: ['warnings', i] }
		const field = diagnosticField(a.warnings[i], b.warnings[i])
		if (field) return { kind: `warnings/${field}`, path: ['warnings', i, field] }
	}
}

export function compareReplies(probe: readonly string[], request: Request, reference: Response, actual: Response) {
	const problem = responseProblem(reference, request) ?? responseProblem(actual, request)
	const place = replyDifference(reference, actual) ?? (problem ? { kind: problem, path: [problem] } : undefined)
	if (place) return {
		signature: { probe, entry: request.entry, strict: request.strict, reference: outcomeName(reference), actual: outcomeName(actual), kind: place.kind },
		path: place.path,
	}
}

// Keep each line end with the line it ends. An unterminated last line stays unterminated.
export const linesOf = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []

// A sweep partitions the text it began with. Round byte ranges up to the next character boundary.
function* chunks(text: string, unit: 'line' | 'byte', width: number) {
	if (unit === 'line') {
		const lines = linesOf(text)
		for (let i = 0; i < lines.length; i += width) yield lines.slice(i, i + width).join('')
	} else {
		const bytes = Buffer.from(text)
		for (let start = 0; start < bytes.length;) {
			let end = Math.min(start + width, bytes.length)
			while ((bytes[end] & 0xc0) === 0x80) end++
			yield bytes.toString('utf8', start, end)
			start = end
		}
	}
}

/** Reduce by line groups, then byte ranges. If every replay succeeded, completing the single-byte pass proves
 * minimality under one byte deletion that leaves UTF-8 text and the same signature. Other deletion orders may do better. */
export function reduceDocument(original: string, preserves: (text: string) => boolean, limit = 512) {
	let document = original, attempts = 0
	for (const unit of ['line', 'byte'] as const) {
		let width = Math.max(1, unit === 'line' ? linesOf(document).length : Buffer.byteLength(document))
		while (width > 0) {
			const before = document
			let kept = '', end = 0
			for (const chunk of chunks(before, unit, width)) {
				if (attempts === limit) return { document, attempts, limited: true }
				attempts++
				end += chunk.length
				const candidate = kept + before.slice(end)
				if (preserves(candidate)) document = candidate
				else kept += chunk
			}
			if (before === document) width = Math.floor(width / 2)
		}
	}
	return { document, attempts, limited: false }
}
