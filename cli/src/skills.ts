// The Agent Skills profile: what the Agent Skills specification asks of the front matter of a SKILL.md. The rules are
// those of docs/specification.mdx in github.com/agentskills/agentskills at commit 83021e2. Where that text leaves a
// reading open, the profile reads as the reference validator of the same commit does
// (skills-ref/src/skills_ref/validator.py): a name may hold the letters and digits of any script, and a name and the
// name of its directory are compared after NFKC normalisation. Unlike the validator, the profile trims nothing, and
// it reports a field that the specification does not name as a warning.
import type { CoreInspection, SourcePosition } from '../../js/src/index.ts'

// Without the u flag, i folds the ASCII letters only.
export const SKILL_FILE = /^skill\.md$/i

export interface SkillFinding {
	readonly ruleId: string
	readonly severity: 'error' | 'warning'
	/** The start of the key or of the value that the finding concerns, or the opening fence for a field that is missing. */
	readonly position: SourcePosition | 'opening fence'
	readonly message: string
	readonly hint?: string
}

const FIELDS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])

// A description is blank as skills-ref finds it blank, with Python's str.strip() (validator.py, line 70), which is not
// JavaScript's trim(): Python also strips U+001C to U+001F and U+0085, and it keeps U+FEFF.
const BLANK = /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/
const NAME_MAXIMUM = 64
const DESCRIPTION_MAXIMUM = 1024
const COMPATIBILITY_MAXIMUM = 500

// Python's str.isalnum, which the reference validator asks of each character of a name: a letter or a number.
const LETTERS_DIGITS_HYPHENS = /^[\p{L}\p{N}-]*$/u

const codePoints = (text: string): number => [...text].length

const isMapping = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

function kindOf(value: unknown): string {
	if (value === null) return 'null'
	if (Array.isArray(value)) return 'a sequence'
	if (value instanceof Date) return 'an instant'
	return isMapping(value) ? 'a mapping' : `a ${typeof value}`
}

// A number, a boolean, an instant or a null is a string once it is quoted. A collection is not.
const quoteHint = (value: unknown): string | undefined =>
	Array.isArray(value) || isMapping(value) ? undefined : 'Quote the value to keep its text'

/**
 * The findings of the profile for front matter that has a value, with the inspection that gave the value, in a file
 * in the directory of this name. Front matter that Core refuses has its error, and nothing for the profile to read.
 */
export function skillFindings(value: Record<string, unknown>, inspection: CoreInspection, directory: string): SkillFinding[] {
	const findings: SkillFinding[] = []
	const starts = (places: CoreInspection['keys'] | CoreInspection['scalars']) =>
		new Map(places.map(place => [JSON.stringify(place.path), place.span.start]))
	const keys = starts(inspection.keys)
	const scalars = starts(inspection.scalars)
	// A scalar stands at its own start. A collection has no place of its own, so it stands at its key.
	function valueAt(...path: string[]): SourcePosition {
		const place = scalars.get(JSON.stringify(path)) ?? keys.get(JSON.stringify(path))
		if (!place) throw new Error(`Expected the place of ${path.join('.')}`)
		return place
	}
	function error(field: string, position: SkillFinding['position'], message: string, hint?: string) {
		findings.push({ ruleId: `skills/${field}`, severity: 'error', position, message, ...(hint === undefined ? {} : { hint }) })
	}
	/** The text of a field that is a string. A required field that is missing and a field that is no string are findings. */
	function stringField(field: string, required: boolean): string | undefined {
		if (!Object.hasOwn(value, field)) {
			if (required) error(field, 'opening fence', `the required field ${field} is missing`)
			return
		}
		const member = value[field]
		if (typeof member === 'string') return member
		error(field, valueAt(field), `${field} must be a string, not ${kindOf(member)}`, quoteHint(member))
	}
	function lengthWithin(field: string, text: string, maximum: number) {
		const length = codePoints(text)
		if (length < 1 || length > maximum) error(field, valueAt(field), `${field} must have 1 to ${maximum} characters, not ${length}`)
	}

	const written = stringField('name', true)
	if (written !== undefined) {
		const name = written.normalize('NFKC')
		const at = valueAt('name')
		lengthWithin('name', name, NAME_MAXIMUM)
		if (!LETTERS_DIGITS_HYPHENS.test(name) || name !== name.toLowerCase())
			error('name', at, 'name may hold lowercase letters, digits and hyphens only')
		if (name.startsWith('-') || name.endsWith('-')) error('name', at, 'name must not start or end with a hyphen')
		if (name.includes('--')) error('name', at, 'name must not hold two hyphens in a row')
		if (name !== '' && name !== directory.normalize('NFKC'))
			error('name', at, `name must be the name of the directory of the file, "${directory}"`)
	}

	const description = stringField('description', true)
	if (description !== undefined) {
		if (BLANK.test(description)) error('description', valueAt('description'), 'description must not be blank')
		else lengthWithin('description', description, DESCRIPTION_MAXIMUM)
	}

	stringField('license', false)

	const compatibility = stringField('compatibility', false)
	if (compatibility !== undefined) lengthWithin('compatibility', compatibility, COMPATIBILITY_MAXIMUM)

	if (Object.hasOwn(value, 'metadata')) {
		const { metadata } = value
		if (!isMapping(metadata))
			error('metadata', valueAt('metadata'), `metadata must be a mapping of strings, not ${kindOf(metadata)}`)
		// The keys of the inspection are in the order of the input, and a member of metadata is two keys deep.
		else for (const { path: [field, member, ...deeper] } of inspection.keys) {
			if (field !== 'metadata' || member === undefined || deeper.length || typeof metadata[member] === 'string') continue
			error('metadata', valueAt(field, member),
				`the member "${member}" of metadata must be a string, not ${kindOf(metadata[member])}`, quoteHint(metadata[member]))
		}
	}

	// The specification's own wording: a space-separated string. It names no tools to check the words against.
	stringField('allowed-tools', false)

	for (const { path: [field, ...deeper], span } of inspection.keys) {
		if (deeper.length || FIELDS.has(field)) continue
		findings.push({ ruleId: 'skills/unknown-field', severity: 'warning', position: span.start,
			message: `the Agent Skills specification names no field "${field}"`, hint: 'Move it into metadata, or remove it' })
	}
	return findings
}
