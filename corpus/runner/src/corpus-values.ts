/**
 * The host values a call can supply and JSON cannot express: NaN, the infinities, negative zero, and dates outside
 * what Lima reads. A fixture names each in a host-number or host-date marker, which lima-2/fixture.ts decodes.
 */

export type HostNumberLiteral = 'nan' | 'infinity' | '-infinity' | '-0'

export const HOST_NUMBERS: Record<HostNumberLiteral, number> = {
	nan: NaN,
	infinity: Infinity,
	'-infinity': -Infinity,
	'-0': -0,
}

export const HOST_DATE_SENTINELS = ['invalid', 'year-underflow', 'year-overflow'] as const
export type HostDateSentinel = typeof HOST_DATE_SENTINELS[number]

export function hostDate(sentinel: HostDateSentinel): Date {
	switch (sentinel) {
		case 'invalid':
			return new Date(NaN)
		case 'year-underflow': {
			// Date.UTC(0, ...) would map year 0 to 1900 (the classic
			// two-digit-year quirk) — setUTCFullYear bypasses that.
			const date = new Date(0)
			date.setUTCFullYear(0, 0, 1)
			date.setUTCHours(0, 0, 0, 0)
			return date
		}
		case 'year-overflow':
			return new Date(Date.UTC(10000, 0, 1, 0, 0, 0))
		default:
			throw new Error(`unknown host-date sentinel "${sentinel}"`)
	}
}
