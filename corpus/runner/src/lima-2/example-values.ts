// §2 prints both numeric kinds as JSON numbers, and instants as UTC strings.
// Read the value from the result cell. Consult the document and options only
// where that spelling admits more than one Lima kind.
const numberLiteral = /^-?(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/
const dateLiteral = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d))?$/

function canonicalInstant(value: string): boolean {
	if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) || value.startsWith('0000')) return false
	const date = new Date(value)
	return Number.isFinite(date.getTime()) && date.toISOString() === value.slice(0, -1) + '.000Z'
}

function directMembers(input: string): Map<string, string> | undefined {
	const members = new Map<string, string>()
	for (const line of input.split(/\r\n|\r|\n/)) {
		if (!line) continue
		const member = /^(?:([\w-]+)|"([^"\\]*)"):[ \t]+(.+)$/.exec(line)
		if (!member) return
		const key = member[1] ?? member[2]
		if (members.has(key)) return
		members.set(key, member[3].trim())
	}
	return members
}

function ownValue(object: unknown, key: PropertyKey): unknown {
	return object == null ? undefined : Object.getOwnPropertyDescriptor(object, key)?.value
}

export function exampleResult(printed: unknown, input: string, options: unknown): Record<string, unknown> {
	if (!printed || typeof printed !== 'object' || Array.isArray(printed)) throw new Error('expected a result mapping')
	const members = directMembers(input)
	const partials = ownValue(options, 'partials')
	// A copied safe integer can only be a float if the document has a
	// fraction or exponent, or if a partial supplied the number (§§6, 8.1).
	const mayContainFloat = /\.\d|\d[eE][+-]?\d/.test(input) || partials != null

	function encode(value: unknown, source?: string, supplied?: unknown): unknown {
		const partial = source?.match(/^\$\(([\w/-]+)\)$/)
		if (partial) supplied = ownValue(partials, partial[1])
		if (Array.isArray(value)) {
			// Flat flow sequences of scalars in the tables. Refuse an ambiguous
			// source below if its structure needs another reading.
			const items = source?.match(/^\[([^\[\]{}"'#]*)\]$/)?.[1].split(',')
			return value.map((child, i) => {
				const item = items?.length === value.length ? items[i].trim() : undefined
				return encode(child, item, ownValue(supplied, i))
			})
		}
		if (value !== null && typeof value === 'object') {
			const mapping = Object.fromEntries(Object.entries(value).map(([key, child]) =>
				[key, encode(child, undefined, ownValue(supplied, key))]))
			return Object.hasOwn(mapping, '$type') ? { $type: 'mapping', value: mapping } : mapping
		}
		if (typeof value === 'number') {
			if (!Number.isSafeInteger(value) || typeof supplied === 'number') return { $type: 'float', value }
			if (!mayContainFloat) return value
			if (source && numberLiteral.test(source)) {
				return /[.eE]/.test(source) ? { $type: 'float', value } : value
			}
		} else if (typeof value === 'string' && canonicalInstant(value)) {
			if (typeof supplied === 'string' || source === JSON.stringify(value) || source === "'" + value + "'") return value
			if (supplied instanceof Date || source && dateLiteral.test(source)) {
				return { $type: 'instant', value }
			}
		} else return value
		throw new Error(`cannot determine the scalar kind of ${JSON.stringify(value)} from the example`)
	}

	return Object.fromEntries(Object.entries(printed).map(([k, v]) => [k, encode(v, members?.get(k))]))
}
