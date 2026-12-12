export function emitModule(value: unknown): string {
	const seen = new Set<string>()
	const indices = new Map<string, number>()

	function findRepeated(member: unknown) {
		if (typeof member === 'string') {
			if (seen.has(member)) {
				if (!indices.has(member)) indices.set(member, indices.size)
			} else seen.add(member)
		} else if (typeof member === 'object' && member !== null) Object.values(member).forEach(findRepeated)
	}

	function emit(member: unknown): string {
		if (typeof member === 'string') {
			const index = indices.get(member)
			return index === undefined ? JSON.stringify(member) : `$strings[${index}]`
		}
		if (member === null || typeof member === 'boolean' || typeof member === 'number') return String(member)
		if (member instanceof Date) return `new Date(${member.getTime()})`
		if (Array.isArray(member)) return `[${member.map(emit).join(',')}]`
		if (typeof member !== 'object' || Object.getPrototypeOf(member) !== null) throw new TypeError('Cannot emit this Lima value')
		// A computed key keeps __proto__ as an own property.
		const entries = Object.entries(member).map(([key, child]) => `[${JSON.stringify(key)}]:${emit(child)}`)
		return `{${['__proto__:null', ...entries].join(',')}}`
	}

	findRepeated(value)
	// Bun's minifier inlines string constants. Share strings through an array.
	const strings = [...indices.keys()].map(text => JSON.stringify(text))
	const table = strings.length ? `const $strings = [${strings.join(',')}];\n` : ''
	return `${table}export default ${emit(value)};`
}
