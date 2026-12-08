/** Small parameter-validation helpers shared by the generator functions. */
import { integer, type FixtureValue } from '../lima-2/fixture.ts'

/** The scalar element of a generated partial: the float 1, as a fixture writes it. */
export const ONE: FixtureValue = { $type: 'float', value: '1.0' }

export function requireString(
	parameters: Record<string, unknown>,
	name: string,
	fallback?: string
): string {
	const value = parameters[name]
	if (value === undefined && fallback !== undefined) return fallback
	if (typeof value !== 'string') {
		throw new Error(`generator parameter "${name}" must be a string`)
	}
	return value
}

/** The largest integer a generator parameter may hold: a fixture bounds the work it asks for. */
const MAXIMUM = 131072

/** An integer parameter as a fixture spells it: the string of its decimal spelling (lima-2/fixture.ts). */
export function requireNonNegativeInt(parameters: Record<string, unknown>, name: string, maximum = MAXIMUM): number {
	return integer(parameters[name], `generator parameter "${name}"`, 0, maximum)
}

export function requirePositiveInt(parameters: Record<string, unknown>, name: string): number {
	return integer(parameters[name], `generator parameter "${name}"`, 1, MAXIMUM)
}
