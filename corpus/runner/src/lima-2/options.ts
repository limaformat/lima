// Closed vocabulary for the host options of a case: named fixtures, and the JavaScript expressions that the
// specification prints. Factories create fresh host values for each call; fixture text is never run.
const expressions: Record<string, (onGetterRead?: () => void) => unknown> = {
	'{get strict() { return false }}': onGetterRead => ({
		get strict() {
			onGetterRead?.()
			return false
		},
	}),
	'{get partials() { return {} }}': onGetterRead => ({
		get partials() {
			onGetterRead?.()
			return {}
		},
	}),
	'partial-hole-at-node-limit': () => ({ partials: { p: Array(4095).fill(0).concat(Array(1)) } }),
	'partial-array-symbol-and-hole': () => ({ partials: { p: Object.assign(Array(1), { [Symbol()]: 0 }) } }),
	'partial-array-properties': () => {
		const p = Object.defineProperty([1], '0', { enumerable: false })
		Object.defineProperty(p, 'extra', { enumerable: true, get() { throw new Error('non-index getter invoked') } })
		return { partials: { p } }
	},
	'{partials: {p: new Date(-100)}}': () => ({ partials: { p: new Date(-100) } }),
	'partial-undefined': () => ({ partials: { p: undefined } }),
	'partial-structural-mapping': () => {
		const prototype = Object.assign(Object.create(null), { inherited: 1 })
		const p = Object.assign(Object.create(prototype), { own: true })
		Object.defineProperty(p, 'hidden', { value: false })
		return { partials: { p } }
	},
	// Deeper than the probe wire carries (corpus/lima-2/protocol.md).
	'partial-nested-beyond-wire-depth': () => ({
		partials: { p: Array.from({ length: 43 }).reduce<unknown>(v => ({ k: v }), 0) },
	}),
	'partial-shared-node-budget': () => {
		const child = Array(2047).fill(0)
		return { partials: { p: { a: child, b: child } } }
	},
	'Object.defineProperty({}, "strict", {value: false})': () => Object.defineProperty({}, 'strict', { value: false }),
	'partial-cycle': () => {
		const p: Record<string, unknown> = {}
		p.self = p
		return { partials: { p } }
	},
	'shared-partial': () => {
		const shared = { text: '${x}' }
		return { partials: { p: [shared, shared] } }
	},
	'partial-root-accessor': () => ({ partials: { get p() { throw new Error('partial getter invoked') } } }),
	'partial-array-accessor': () => ({ partials: { p: Object.defineProperty([0], 0, {
		get() { throw new Error('element getter invoked') },
	}) } }),
	'null': () => null,
	'undefined': () => undefined,
	'[]': () => [],
	'new (class Options {})()': () => new (class Options {})(),
	'{mode: "core", partials: undefined}': () => ({ mode: 'core', partials: undefined }),
	'{mode: "references", partials: undefined}': () => ({ mode: 'references', partials: undefined }),
	'{partials: {[Symbol()]: 0}}': () => ({ partials: { [Symbol()]: 0 } }),
	'{partials: {p: {[Symbol()]: 0}}}': () => ({ partials: { p: { [Symbol()]: 0 } } }),
	'{partials: {p: Array(1)}}': () => ({ partials: { p: Array(1) } }),
}

/** The named host fixtures and printed expressions a binding may be asked to express. */
export const hostExpressions: readonly string[] = Object.keys(expressions)

export function exampleOptions(expression: string, onGetterRead?: () => void): unknown {
	if (!Object.hasOwn(expressions, expression)) throw new Error(`unknown options expression ${expression}`)
	return expressions[expression](onGetterRead)
}
