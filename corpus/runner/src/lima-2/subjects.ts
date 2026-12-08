/**
 * The subject of a date, number or escape diagnostic (§10): the offending spelling on its line. The runner finds the
 * spellings a line holds that the rule of the code refuses with its own small reading of §3.1 and §6, which shares
 * no code with a reader, and a message must name one of them. Other prose is the binding's own.
 */

// §6 `number`, wherever it occurs on the line.
const NUMBER = /-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/g
// §6 `iso-day`, alone or opening a `timestamp-shape`. The four-digit offset comes first, so that it is taken whole.
const DATE = /[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]*)?)?(?:[ \t]*(?:[Zz]|[+-](?:[0-9]{4}|[0-9]{1,2}(?::[0-9]{2})?)))?)?/g
// §6 `date`, by its components.
const LIMA_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:Z|([+-])([0-9]{2}):([0-9]{2})))?$/

// §6 step 3. An integer outside the safe range, or a float that overflows or rounds a nonzero value to zero.
function refusedNumber(spelling: string): boolean {
	const value = Number(spelling)
	if (!/[.eE]/.test(spelling)) return !Number.isSafeInteger(value)
	return !Number.isFinite(value) || value === 0 && /[1-9]/.test(spelling.split(/[eE]/)[0])
}

// §6 steps 4 and 5. A date with an invalid component, offset or resulting year, or any other timestamp shape. The
// host calendar decides whether the day exists.
function refusedDate(spelling: string): boolean {
	const match = LIMA_DATE.exec(spelling)
	if (!match) return true
	const [year, month, day, hour, minute, second] = match.slice(1, 7).map(part => Number(part ?? 0))
	const zoneHour = Number(match[8] ?? 0), zoneMinute = Number(match[9] ?? 0)
	if (year < 1 || hour > 23 || minute > 59 || second > 59 || zoneMinute > 59 || zoneHour * 60 + zoneMinute > 14 * 60) return true
	const local = new Date(0)
	local.setUTCFullYear(year, month - 1, day)
	local.setUTCHours(hour, minute, second)
	if (local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return true
	const offset = (match[7] === '-' ? -1 : 1) * (zoneHour * 60 + zoneMinute) * 60_000
	const utcYear = new Date(local.getTime() - offset).getUTCFullYear()
	return utcYear < 1 || utcYear > 9999
}

// §3.1 step 3. Each escape spelling of the line that no double-quoted string may hold. Backslashes pair from the
// left within a run, as they do inside a quoted region.
function refusedEscapes(line: string): string[] {
	const refused: string[] = []
	for (let i = line.indexOf('\\'); i >= 0 && i + 1 < line.length; i = line.indexOf('\\', i)) {
		const type = String.fromCodePoint(line.codePointAt(i + 1)!)
		let end = i + 1 + type.length
		const count = type === 'x' ? 2 : type === 'u' ? 4 : type === 'U' ? 8 : 0
		const start = end
		while (end - start < count && /^[0-9A-Fa-f]$/.test(line[end] ?? '')) end++
		const scalar = parseInt(line.slice(start, end), 16)
		const valid = count === 0 ? '\\"/nrtbf'.includes(type)
			: end - start === count && scalar <= 0x10ffff && !(scalar >= 0xd800 && scalar <= 0xdfff)
		if (!valid) refused.push(line.slice(i, end))
		i = end
	}
	return refused
}

/** The spellings on a line that the rule of a date, number or escape code refuses. Undefined for any other code. */
export function refusedSpellings(code: string, line: string): string[] | undefined {
	switch (code) {
		case 'INVALID_NUMBER': return (line.match(NUMBER) ?? []).filter(refusedNumber)
		case 'INVALID_DATE': return (line.match(DATE) ?? []).filter(refusedDate)
		case 'INVALID_ESCAPE': return refusedEscapes(line)
	}
}

/** A message may shorten a spelling to this many code points or more, followed by an ellipsis. */
export const PREVIEW_CODE_POINTS = 120

// A message may quote controls, separators or backslashes as a JSON string.
const QUOTED = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/g

/** Whether a message names a spelling: as it stands or inside a JSON string, whole or as a preview of a long one. */
export function namesSpelling(message: string, spelling: string): boolean {
	const texts = [message, ...(message.match(QUOTED) ?? []).map(quoted => JSON.parse(quoted) as string)]
	if (texts.some(text => text.includes(spelling))) return true
	const points = [...spelling]
	if (points.length <= PREVIEW_CODE_POINTS) return false
	const opening = points.slice(0, PREVIEW_CODE_POINTS).join('')
	return texts.some(text => {
		const at = text.indexOf(opening)
		if (at < 0) return false
		let shared = opening.length
		while (shared < spelling.length && text[at + shared] === spelling[shared]) shared++
		return text[at + shared] === '…'
	})
}
