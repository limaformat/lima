import { requirePositiveInt, requireString } from './params.ts'

/**
 * `repeated-key` — a document with `count` distinct top-level keys
 * (`${keyPrefix}0`, `${keyPrefix}1`, ...). Used to test the top-level
 * key-count boundary of 128 entries.
 *
 * Parameters: `count` (positive integer), optional `keyPrefix` (default
 * `"k"`), optional `value` (default `"v"`).
 */
export function repeatedKey(parameters: Record<string, unknown>): string {
	const count = requirePositiveInt(parameters, 'count')
	const keyPrefix = requireString(parameters, 'keyPrefix', 'k')
	const value = requireString(parameters, 'value', 'v')

	const lines: string[] = []
	for (let i = 0; i < count; i++) lines.push(`${keyPrefix}${i}: ${value}`)
	return lines.join('\n')
}
