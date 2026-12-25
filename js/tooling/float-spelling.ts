// lint/float-spelling: a float whose spelling a number does not keep. Lima reads `version: 1.10` as the number 1.1, as
// YAML does, and whoever takes the number never sees the last zero. The rule looks at the spelling alone, as yamllint's
// float-values does, and knows no field names: a version is meant as often as a price.
import type { InspectedScalar } from '../src/inspect.ts'
import { floatText } from '../src/scalars.ts'

// What the reader's number grammar accepts (Lima §6 step 3), what a number prints as, and the floats of YAML that
// non-strict mode reads (§6 step 6): one with a plus sign, and one with a point and no digit after it.
const DECIMAL = /^[+-]?([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/

/**
 * The exact decimal that a spelling denotes, without its sign, in one notation: its digits without zeros at either
 * end, and the power of ten of the last of them. `1.20e3` is 12 × 10², written `12e2`, and zero is `0e0`.
 */
function decimal(spelling: string): string {
	const match = DECIMAL.exec(spelling)
	if (!match) throw new Error(`Expected the spelling of a float, found ${JSON.stringify(spelling)}`)
	const [, whole, fraction = '', power = '0'] = match
	const written = whole + fraction
	let end = written.length
	while (end > 0 && written[end - 1] === '0') end--
	let start = 0
	while (start < end && written[start] === '0') start++
	if (start === end) return '0e0'
	return `${written.slice(start, end)}e${Number(power) - fraction.length + written.length - end}`
}

/**
 * What to say of the spelling of a float, if anything. A fractional part that ends in `0` is not kept (`1.10`,
 * `2.50`, `1.20e3`), and neither is a decimal that binary64 does not hold: `1.0000000000000001` is the number 1. The
 * comparison is between exact decimals, since the two as numbers are equal by construction. Another notation of the
 * same decimal is fine: `.5`, `1e03`.
 */
export function floatSpellingFinding(scalar: InspectedScalar) {
	if (scalar.kind !== 'float') return
	const { spelling } = scalar
	const shortest = floatText(Number(spelling))
	const mantissa = spelling.split(/[eE]/, 1)[0]
	const paddedFraction = mantissa.includes('.') && mantissa.endsWith('0')
	if (!paddedFraction && decimal(spelling) === decimal(shortest)) return
	return {
		severity: 'warning' as const,
		ruleId: 'lint/float-spelling',
		message: `${spelling} reads as the number ${shortest}`,
		hint: `Quote the value if its spelling matters: "${spelling}"`,
	}
}
