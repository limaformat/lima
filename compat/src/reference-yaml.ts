import { CORE_SCHEMA, load, timestampTag } from 'js-yaml'

export { YAMLException } from 'js-yaml'
export { eventsToAst, loadAll, parseEvents, type MappingNode, type Node } from 'js-yaml'

// Lima §11 compares strict Core with YAML 1.2 core plus the timestamp type.
export const referenceYamlSchema = CORE_SCHEMA.withTags(timestampTag)
export const readReferenceYaml = (source: string): unknown => load(source, { schema: referenceYamlSchema })

// Compare mappings without their host prototypes and normalise signed zero.
// Deep equality compares Date objects by epoch milliseconds, retaining their type.
export function comparisonValue(value: unknown): unknown {
	if (value instanceof Date) return value
	if (Array.isArray(value)) return value.map(comparisonValue)
	if (value !== null && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, comparisonValue(member)]))
	return value === 0 ? 0 : value
}
