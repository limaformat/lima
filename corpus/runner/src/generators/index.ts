import { repeatedScalar } from './repeated-scalar.ts'
import { documentBytes } from './document-bytes.ts'
import { nestedMappings } from './nested-mappings.ts'
import { repeatedKey } from './repeated-key.ts'
import { partialCount } from './partial-count.ts'
import { partialNodeTree } from './partial-node-tree.ts'
import { resultNodeExpansion } from './result-node-expansion.ts'
import type { FixtureValue } from '../lima-2/fixture.ts'

/**
 * A generator's full output: the `.lima` input text plus, for generators
 * that exercise partial-related limits (References §6.2), the `partials`
 * map to parse it against, as a fixture writes values (lima-2/fixture.ts).
 * Most generators only need `input` — a plain `string` return is
 * normalized to `{ input }` with no partials.
 */
export interface GeneratorResult {
	input: string
	partials?: Record<string, FixtureValue>
}

export type GeneratorFn = (parameters: Record<string, unknown>) => string | GeneratorResult

function normalize(result: string | GeneratorResult): GeneratorResult {
	return typeof result === 'string' ? { input: result } : result
}

/** First-stage generators, implemented per startauftrag.md. */
const IMPLEMENTED: Record<string, GeneratorFn> = {
	'repeated-scalar': repeatedScalar,
	'document-bytes': documentBytes,
	'nested-mappings': nestedMappings,
	'repeated-key': repeatedKey,
	'partial-count': partialCount,
	'partial-node-tree': partialNodeTree,
	'result-node-expansion': resultNodeExpansion,
}

export function runGenerator(name: string, parameters: Record<string, unknown>): GeneratorResult {
	const fn = IMPLEMENTED[name]
	if (fn) return normalize(fn(parameters))
	throw new Error(`generator "${name}" is unknown`)
}

export { IMPLEMENTED }
