import type { Token } from './tokens.ts'

// §§1–2. Instants store whole epoch seconds. The public binding materialises
// each occurrence independently, after References has checked the logical size.
export interface Nodes { nextId: number }

type Node = { id: number }
export type Mapping = Node & { kind: 'mapping'; entries: Record<string, Value> }
export type Sequence = Node & { kind: 'array'; items: Value[] }
export type Scalar = Node & (
	| { kind: 'null' }
	| { kind: 'bool'; value: boolean }
	| { kind: 'int'; value: number; spelling: string }
	| { kind: 'float'; value: number; spelling?: string }
	| { kind: 'instant'; epochSeconds: number; spelling?: string }
	| { kind: 'string'; value: string; tokens?: Token[] }
)
export type Value = Mapping | Sequence | Scalar
export const mapping = (nodes: Nodes): Mapping => ({ id: nodes.nextId++, kind: 'mapping', entries: Object.create(null) })
export const sequence = (nodes: Nodes): Sequence => ({ id: nodes.nextId++, kind: 'array', items: [] })
export const nil = (nodes: Nodes): Scalar => ({ id: nodes.nextId++, kind: 'null' })

export function native(value: Value): unknown {
	switch (value.kind) {
		case 'mapping': {
			const object = Object.create(null)
			for (const k in value.entries) object[k] = native(value.entries[k])
			return object
		}
		case 'array': return value.items.map(native)
		case 'instant': return new Date(value.epochSeconds * 1000)
		case 'null': return null
		default: return value.value
	}
}
