import type { Token } from './tokens.ts'

// §§1–2. Instants store whole epoch seconds. The public binding materialises
// each occurrence independently, after References has checked the logical size.
export type Mapping = { kind: 'mapping'; entries: Map<string, Value> }
export type Sequence = { kind: 'array'; items: Value[] }
export type Scalar =
	| { kind: 'null' }
	| { kind: 'bool'; value: boolean }
	| { kind: 'int' | 'float' | 'instant'; value: number }
	| { kind: 'string'; value: string; tokens?: Token[] }
export type Value = Mapping | Sequence | Scalar
export const mapping = (): Mapping => ({ kind: 'mapping', entries: new Map() })
export const sequence = (): Sequence => ({ kind: 'array', items: [] })
export const nil: Scalar = { kind: 'null' }

export function native(value: Value): unknown {
	switch (value.kind) {
		case 'mapping': {
			const object = Object.create(null)
			for (const [k, child] of value.entries) object[k] = native(child)
			return object
		}
		case 'array': return value.items.map(native)
		case 'instant': return new Date(value.value * 1000)
		case 'null': return null
		default: return value.value
	}
}

export function depth(value: Value): number {
	if (value.kind !== 'array' && value.kind !== 'mapping') return 0
	let greatest = 0
	for (const child of value.kind === 'array' ? value.items : value.entries.values())
		greatest = Math.max(greatest, depth(child))
	return 1 + greatest
}
