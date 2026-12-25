import type { Token } from './tokens.ts'

// §§1–2. Instants store whole epoch seconds. The public binding materialises
// each occurrence independently, after References has checked the logical size.
export interface Nodes { nextId: number; containerCount: number }

type Node = { id: number }
export type Mapping = Node & { kind: 'mapping'; entries: Record<string, Value> }
export type Sequence = Node & { kind: 'array'; items: Value[] }
export type Scalar = Node & (
	| { kind: 'null' }
	| { kind: 'bool'; value: boolean; spelling?: string }
	| { kind: 'int'; value: number; spelling: string }
	| { kind: 'float'; value: number; spelling?: string }
	| { kind: 'instant'; epochSeconds: number; spelling?: string }
	| { kind: 'string'; value: string; tokens?: Token[]; quoted?: boolean }
)
export type Value = Mapping | Sequence | Scalar
export function mapping(nodes: Nodes): Mapping {
	nodes.containerCount++
	return { id: nodes.nextId++, kind: 'mapping', entries: Object.create(null) }
}

export function sequence(nodes: Nodes): Sequence {
	nodes.containerCount++
	return { id: nodes.nextId++, kind: 'array', items: [] }
}

export const nil = (nodes: Nodes): Scalar => ({ id: nodes.nextId++, kind: 'null' })

// An unshared tree can hand its dictionaries to the caller after replacing their abstract values.
export function native(value: Value, reuseEntries = false): unknown {
	function visit(node: Value): unknown {
		switch (node.kind) {
			case 'mapping': {
				const object: Record<string, unknown> = reuseEntries ? node.entries : Object.create(null)
				for (const key in node.entries) object[key] = visit(node.entries[key])
				return object
			}
			case 'array': return node.items.map(visit)
			case 'instant': return new Date(node.epochSeconds * 1000)
			case 'null': return null
			default: return node.value
		}
	}
	return visit(value)
}
