/**
 * The shared generators as a Lima 2.1 case calls them. The generators keep the contract of the earlier corpora, whose
 * cases supply an integer parameter as a JSON number. A 2.1 case holds no JSON number, so every parameter it supplies
 * is a string: this boundary decodes an integer parameter, within what a 2.1 case may ask for, and refuses a name
 * that the generator does not take. [Generator contracts](../../../../docs/corpus-design/README.md#91-first-stage-generator-parameter-contracts)
 */
import { runGenerator } from '../generators/index.ts'
import { float, integer, type FixtureValue } from './fixture.ts'

/** The parameters of each generator: its integers with the largest value a 2.1 case may supply, and its text. */
export const PARAMETERS: Record<string, { integers: Record<string, number>; text: readonly string[] }> = {
	'repeated-scalar': { integers: { length: 131072 }, text: ['key', 'codePoint'] },
	'document-bytes': { integers: { length: 131072 }, text: ['fillCodePoint'] },
	'nested-mappings': { integers: { depth: 256 }, text: ['key', 'leafValue'] },
	'repeated-key': { integers: { count: 131072 }, text: ['keyPrefix', 'value'] },
	'partial-count': { integers: { count: 131072 }, text: ['namePrefix'] },
	'partial-node-tree': { integers: { totalNodes: 131072 }, text: ['partialName'] },
	'result-node-expansion': { integers: { topLevelKeys: 131072, partialNodes: 131072 }, text: ['keyPrefix', 'partialName', 'referenceSyntax'] },
}

// What a generator computes, as a fixture writes it. A number is a float, as a JavaScript call supplies one, and
// becomes its spelling here, where it enters the case.
function written(value: unknown, where: string): FixtureValue {
	if (typeof value === 'string') return value
	if (typeof value === 'number') return float(value.toExponential())
	if (Array.isArray(value)) return value.map((item, i) => written(item, `${where}[${i}]`))
	throw new Error(`${where}: a generator computes text, numbers and arrays of them`)
}

/** The input and partials of a case's generator. A failure names the parameter. */
export function generate(generator: { name: string; parameters: Record<string, unknown> }): { input: string; partials?: Record<string, FixtureValue> } {
	const { name } = generator
	if (!Object.hasOwn(PARAMETERS, name)) throw new Error(`generator.name: no generator is named ${JSON.stringify(name)}`)
	const { integers, text } = PARAMETERS[name]
	const parameters: Record<string, unknown> = {}
	for (const [parameter, value] of Object.entries(generator.parameters)) {
		const where = `generator.parameters.${parameter}`
		if (Object.hasOwn(integers, parameter)) parameters[parameter] = integer(value, where, 0, integers[parameter])
		else if (!text.includes(parameter)) throw new Error(`${where}: ${name} takes ${[...Object.keys(integers), ...text].join(', ')}`)
		else if (typeof value !== 'string') throw new Error(`${where}: a parameter is a string, not ${JSON.stringify(value)}`)
		else parameters[parameter] = value
	}
	const { input, partials } = runGenerator(name, parameters)
	if (!partials) return { input }
	return { input, partials: Object.fromEntries(Object.entries(partials).map(([key, value]) => [key, written(value, `the partial ${key} of ${name}`)])) }
}
