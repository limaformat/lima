import { requirePositiveInt, requireString } from './params.ts'
import type { GeneratorResult } from './index.ts'

/**
 * `result-node-expansion` — `topLevelKeys` top-level keys, each a pure
 * reference to the *same* partial (`partialNodes` nodes, per the
 * References §6.2 `nodeCount` formula). Since a pure reference is a
 * structural deep copy (References §3.1), each reference multiplies the
 * final result's node count independently of the other references. Tests
 * the total-result-node boundary (References §6.2, max 65,536) — this is
 * exactly the "128 top-level keys each referencing the same 4,096-node
 * partial" scenario documented in docs/corpus-design/README.md §6.
 *
 * Parameters: `topLevelKeys` (positive integer), `partialNodes` (positive
 * integer), optional `keyPrefix` (default `"k"`), optional `partialName`
 * (default `"big"`), optional `referenceSyntax` (`"1.0"` by default,
 * `"2.0"` for `$(name)`).
 */
export function resultNodeExpansion(parameters: Record<string, unknown>): GeneratorResult {
	const topLevelKeys = requirePositiveInt(parameters, 'topLevelKeys')
	const partialNodes = requirePositiveInt(parameters, 'partialNodes')
	const keyPrefix = requireString(parameters, 'keyPrefix', 'k')
	const partialName = requireString(parameters, 'partialName', 'big')
	const referenceSyntax = requireString(parameters, 'referenceSyntax', '1.0')
	if (referenceSyntax !== '1.0' && referenceSyntax !== '2.0') {
		throw new Error('generator parameter "referenceSyntax" must be "1.0" or "2.0"')
	}
	const token = referenceSyntax === '2.0' ? `$(${partialName})` : `(%${partialName})`

	const elements = Array.from({ length: partialNodes - 1 }, () => 1)
	const lines: string[] = []
	for (let i = 0; i < topLevelKeys; i++) lines.push(`${keyPrefix}${i}: ${token}`)

	return { input: lines.join('\n'), partials: { [partialName]: elements } }
}
