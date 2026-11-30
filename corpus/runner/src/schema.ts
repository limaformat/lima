/**
 * Validator for corpus/schema/case.schema.json.
 *
 * This is a dedicated validator for this one, fixed schema rather than a
 * generic JSON Schema engine — the schema is small, known at build time,
 * and does not change per input. Avoiding a general-purpose dependency
 * (e.g. ajv) keeps the corpus foundation dependency-free, at the cost of
 * needing to keep this file in sync if case.schema.json's shape changes.
 * The enums below are read directly from the schema file, not duplicated
 * by hand, to reduce that risk.
 */

import schemaDoc from '../../schema/case.schema.json' with { type: 'json' }

type JsonSchemaDoc = typeof schemaDoc

const SPEC_VALUES = schemaDoc.properties.spec.enum as readonly string[]
const API_VALUES = schemaDoc.properties.api.enum as readonly string[]
const GENERATOR_NAMES = schemaDoc.$defs.generator.properties.name.enum as readonly string[]
const DIAGNOSTIC_CODES = schemaDoc.$defs.diagnostic.properties.code.enum as readonly string[]
const ID_PATTERN = new RegExp(schemaDoc.properties.id.pattern)
const INPUT_FILE_PATTERN = new RegExp(schemaDoc.properties.inputFile.pattern)
const TAG_PATTERN = new RegExp(schemaDoc.properties.tags.items.pattern)
const INSTANT_PATTERN = new RegExp(
	(schemaDoc.$defs.corpusValue.oneOf[5] as any).properties.value.pattern
)
const HOST_DATE_SENTINELS = (schemaDoc.$defs.corpusValue.oneOf[9] as any).properties.value
	.enum as readonly string[]

export interface ValidationResult {
	valid: boolean
	errors: string[]
}

function fail(errors: string[], path: string, message: string): void {
	errors.push(`${path || '<root>'}: ${message}`)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateDiagnostic(value: unknown, path: string, errors: string[]): void {
	if (!isPlainObject(value)) return fail(errors, path, 'must be an object')
	const allowed = new Set([
		'line',
		'column',
		'token',
		'key',
		'partial',
		'path',
		'contains',
		'code',
	])
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) fail(errors, path, `unexpected property "${key}"`)
	}
	if (!('code' in value)) fail(errors, path, 'missing required property "code"')
	else if (!DIAGNOSTIC_CODES.includes(value.code as string)) {
		fail(errors, `${path}.code`, `must be one of ${DIAGNOSTIC_CODES.join(', ')}`)
	}
	for (const field of ['line', 'column'] as const) {
		if (field in value) {
			const v = value[field]
			if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
				fail(errors, `${path}.${field}`, 'must be an integer >= 1')
			}
		}
	}
	for (const field of ['token', 'key', 'partial', 'path', 'contains'] as const) {
		if (field in value && typeof value[field] !== 'string') {
			fail(errors, `${path}.${field}`, 'must be a string')
		}
	}
}

function validateCorpusValue(value: unknown, path: string, errors: string[]): void {
	if (value === null || typeof value === 'boolean' || typeof value === 'number') return
	if (typeof value === 'string') return
	if (Array.isArray(value)) {
		value.forEach((item, i) => validateCorpusValue(item, `${path}[${i}]`, errors))
		return
	}
	if (!isPlainObject(value)) {
		return fail(errors, path, 'must be null, boolean, number, string, array, or object')
	}
	if ('$type' in value) {
		const keys = Object.keys(value)
		if (keys.length !== 2 || !keys.includes('$type') || !keys.includes('value')) {
			fail(errors, path, 'marker object must have only $type and value')
		}
		const type = value.$type
		if (type === 'instant') {
			if (typeof value.value !== 'string' || !INSTANT_PATTERN.test(value.value)) {
				fail(errors, `${path}.value`, 'instant value must match YYYY-MM-DDTHH:MM:SSZ')
			}
		} else if (type === 'host-number') {
			if (!['nan', 'infinity', '-infinity', '-0'].includes(value.value as string)) {
				fail(errors, `${path}.value`, 'host-number value must be nan/infinity/-infinity/-0')
			}
		} else if (type === 'host-date') {
			if (!HOST_DATE_SENTINELS.includes(value.value as string)) {
				fail(errors, `${path}.value`, `host-date value must be one of ${HOST_DATE_SENTINELS.join(', ')}`)
			}
		} else if (type === 'int') {
			if (typeof value.value !== 'number' || !Number.isInteger(value.value)) {
				fail(errors, `${path}.value`, 'int value must be an integer')
			}
		} else if (type === 'float') {
			if (typeof value.value !== 'number') fail(errors, `${path}.value`, 'float value must be a number')
		} else {
			fail(errors, `${path}.$type`, `unknown marker type "${String(type)}"`)
		}
		return
	}
	for (const [key, entry] of Object.entries(value)) {
		validateCorpusValue(entry, `${path}.${key}`, errors)
	}
}

function containsNumberKindMarker(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(containsNumberKindMarker)
	if (!isPlainObject(value)) return false
	if (value.$type === 'int' || value.$type === 'float') return true
	return Object.values(value).some(containsNumberKindMarker)
}

export function validateCase(doc: unknown): ValidationResult {
	const errors: string[] = []
	if (!isPlainObject(doc)) {
		return { valid: false, errors: ['<root>: must be an object'] }
	}

	const allowed = new Set([
		'id',
		'spec',
		'specVersion',
		'section',
		'description',
		'input',
		'inputFile',
		'options',
		'api',
		'generator',
		'expect',
		'tags',
		'notes',
	])
	for (const key of Object.keys(doc)) {
		if (!allowed.has(key)) fail(errors, '', `unexpected property "${key}"`)
	}

	for (const required of ['id', 'spec', 'section', 'description', 'expect']) {
		if (!(required in doc)) fail(errors, '', `missing required property "${required}"`)
	}

	if (typeof doc.id === 'string' && !ID_PATTERN.test(doc.id)) {
		fail(errors, 'id', `must match ${ID_PATTERN}`)
	}
	if ('spec' in doc && !SPEC_VALUES.includes(doc.spec as string)) {
		fail(errors, 'spec', `must be one of ${SPEC_VALUES.join(', ')}`)
	}
	if ('specVersion' in doc && !['1.0', '1.1', '1.2', '1.3', '2.0', '2.1'].includes(doc.specVersion as string)) {
		fail(errors, 'specVersion', 'must be one of 1.0, 1.1, 1.2, 1.3, 2.0, 2.1')
	}
	if ((doc.specVersion === '2.0' || doc.specVersion === '2.1') && doc.spec !== 'references') {
		fail(errors, 'specVersion', '2.x is defined only for the References extension')
	}
	if ((doc.specVersion === '2.0' || doc.specVersion === '2.1') && typeof doc.id === 'string' && !doc.id.startsWith('references-2.')) {
		fail(errors, 'id', 'References 2.0 case IDs must begin with references-2.')
	}
	if (typeof doc.id === 'string' && doc.id.startsWith('references-2.') && doc.specVersion !== '2.0' && doc.specVersion !== '2.1') {
		fail(errors, 'specVersion', 'references-2. case IDs require specVersion 2.0 or 2.1')
	}
	if ('api' in doc) {
		if (!API_VALUES.includes(doc.api as string)) {
			fail(errors, 'api', `must be one of ${API_VALUES.join(', ')}`)
		}
		if (doc.api === 'core' && isPlainObject(doc.options) && ('partials' in doc.options || 'mode' in doc.options)) {
			fail(errors, 'options', 'parseCore has no partials or mode option')
		}
		// A `spec: "core"` case tests Core grammar only, never reference
		// resolution — `parse`/`parseReferences` (the References entry
		// points) make no sense as its explicit api. The default is already
		// `core`; an explicit override only exists to be wrong here.
		if (doc.spec === 'core' && doc.api !== 'core') {
			fail(errors, 'api', 'a spec: "core" case must use api: "core" (or omit api)')
		}
	}
	if ('section' in doc && (typeof doc.section !== 'string' || doc.section.length < 1)) {
		fail(errors, 'section', 'must be a non-empty string')
	}
	if ('description' in doc && (typeof doc.description !== 'string' || doc.description.length < 1)) {
		fail(errors, 'description', 'must be a non-empty string')
	}
	if ('input' in doc && typeof doc.input !== 'string') fail(errors, 'input', 'must be a string')
	if ('inputFile' in doc) {
		if (typeof doc.inputFile !== 'string' || !INPUT_FILE_PATTERN.test(doc.inputFile)) {
			fail(errors, 'inputFile', 'must be a bare filename ending in .lima or .bin')
		}
	}

	const inputSources = (['input', 'inputFile', 'generator'] as const).filter((k) => k in doc)
	if (inputSources.length !== 1) {
		fail(
			errors,
			'',
			`exactly one of input, inputFile, generator must be present (found: ${
				inputSources.length === 0 ? 'none' : inputSources.join(', ')
			})`
		)
	}

	if ('options' in doc) {
		const options = doc.options
		if (!isPlainObject(options)) fail(errors, 'options', 'must be an object')
		else {
			for (const key of Object.keys(options)) {
				if (key !== 'strict' && key !== 'mode' && key !== 'partials') {
					fail(errors, 'options', `unexpected property "${key}"`)
				}
			}
			if ('strict' in options && typeof options.strict !== 'boolean') {
				fail(errors, 'options.strict', 'must be a boolean')
			}
			if ('mode' in options && options.mode !== 'core' && options.mode !== 'references') {
				fail(errors, 'options.mode', 'must be core or references')
			}
			if (options.mode === 'core' && 'partials' in options) {
				fail(errors, 'options.partials', 'must not be set when mode is core')
			}
			if ('partials' in options) {
				if (!isPlainObject(options.partials)) fail(errors, 'options.partials', 'must be an object')
				else {
					for (const [key, value] of Object.entries(options.partials)) {
						validateCorpusValue(value, `options.partials.${key}`, errors)
						if (containsNumberKindMarker(value)) {
							fail(errors, `options.partials.${key}`, 'int/float markers are only valid in expect.result')
						}
					}
				}
			}
		}
	}

	if ('generator' in doc) {
		const generator = doc.generator
		if (!isPlainObject(generator)) fail(errors, 'generator', 'must be an object')
		else {
			for (const key of Object.keys(generator)) {
				if (key !== 'name' && key !== 'parameters') {
					fail(errors, 'generator', `unexpected property "${key}"`)
				}
			}
			if (!('name' in generator)) fail(errors, 'generator', 'missing required property "name"')
			else if (!GENERATOR_NAMES.includes(generator.name as string)) {
				fail(errors, 'generator.name', `must be one of ${GENERATOR_NAMES.join(', ')}`)
			}
			if (!('parameters' in generator)) {
				fail(errors, 'generator', 'missing required property "parameters"')
			} else if (!isPlainObject(generator.parameters)) {
				fail(errors, 'generator.parameters', 'must be an object')
			}
		}
	}

	if ('tags' in doc) {
		if (!Array.isArray(doc.tags)) fail(errors, 'tags', 'must be an array')
		else {
			const seen = new Set<string>()
			doc.tags.forEach((tag, i) => {
				if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
					fail(errors, `tags[${i}]`, `must match ${TAG_PATTERN}`)
				}
				if (seen.has(tag as string)) fail(errors, `tags[${i}]`, 'duplicate tag')
				seen.add(tag as string)
			})
		}
	}

	if ('notes' in doc && typeof doc.notes !== 'string') fail(errors, 'notes', 'must be a string')

	if ('expect' in doc) {
		const expectation = doc.expect
		if (!isPlainObject(expectation)) fail(errors, 'expect', 'must be an object')
		else {
			for (const key of Object.keys(expectation)) {
				if (key !== 'result' && key !== 'error' && key !== 'warnings') {
					fail(errors, 'expect', `unexpected property "${key}"`)
				}
			}
			const expectationKinds = (['result', 'error'] as const).filter((k) => k in expectation)
			if (expectationKinds.length !== 1) {
				fail(
					errors,
					'expect',
					`exactly one of result, error must be present (found: ${
						expectationKinds.length === 0 ? 'none' : expectationKinds.join(', ')
					})`
				)
			}
			if ('result' in expectation) {
				validateCorpusValue(expectation.result, 'expect.result', errors)
				if (containsNumberKindMarker(expectation.result) && (doc.spec !== 'core' || (doc.api !== undefined && doc.api !== 'core'))) {
					fail(errors, 'expect.result', 'int/float markers require spec core and api core')
				}
			}
			if ('error' in expectation) validateDiagnostic(expectation.error, 'expect.error', errors)
			if ('warnings' in expectation) {
				if (!Array.isArray(expectation.warnings)) fail(errors, 'expect.warnings', 'must be an array')
				else {
					expectation.warnings.forEach((w, i) =>
						validateDiagnostic(w, `expect.warnings[${i}]`, errors)
					)
				}
			}
		}
	}

	return { valid: errors.length === 0, errors }
}

// Re-exported for callers that want the raw enums (e.g. the generator dispatcher).
export { SPEC_VALUES, API_VALUES, GENERATOR_NAMES, DIAGNOSTIC_CODES }
export type { JsonSchemaDoc }
