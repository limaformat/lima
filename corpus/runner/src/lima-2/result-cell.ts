// Keep numeric spellings while JSON.parse handles nesting, escapes and property
// names. Numeric leaves in the intermediate JSON index the spelling table.
export function readResult(cell: string): Record<string, unknown> {
	const numbers: unknown[] = []
	const indexed = cell.replace(/"(?:\\.|[^"\\])*"(?:\.repeat\(([0-9]+)\))?|[-0-9][0-9.eE+-]*/g, (token, repetitions) => {
		if (token.startsWith('"')) {
			if (repetitions === undefined) return token
			const unit = JSON.parse(token.slice(0, token.lastIndexOf('.repeat')))
			const count = Number(repetitions)
			if ([...unit].length !== 1 || count > 16384) throw new Error('invalid repeated example character')
			return JSON.stringify(unit.repeat(count))
		}
		const value = JSON.parse(token)
		const index = numbers.length
		numbers.push(/[.eE]/.test(token) ? { $type: 'float', value } : value)
		return String(index)
	})
	const printed = JSON.parse(indexed)
	if (printed === null || typeof printed !== 'object' || Array.isArray(printed)) throw new Error('expected a result mapping')

	function member(value: unknown): unknown {
		if (typeof value === 'number') return numbers[value]
		if (Array.isArray(value)) return value.map(member)
		if (value === null || typeof value !== 'object') return value
		if (Object.hasOwn(value, '$instant') && Object.keys(value).length === 1)
			return { $type: 'instant', value: Reflect.get(value, '$instant') }
		const escaped = Object.hasOwn(value, '$mapping') && Object.keys(value).length === 1
		const object = escaped ? Reflect.get(value, '$mapping') : value
		if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error('expected mapping members')
		const mapping = members(object)
		return Object.hasOwn(mapping, '$type') ? { $type: 'mapping', value: mapping } : mapping
	}
	function members(mapping: object): Record<string, unknown> {
		return Object.fromEntries(Object.entries(mapping).map(([key, value]) => [key, member(value)]))
	}
	return members(printed)
}
