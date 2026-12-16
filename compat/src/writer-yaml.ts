import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { hostValue, stringOf, type Tagged } from '../../corpus/runner/src/lima-2/wire.ts'
import { eventsToAst, loadAll, parseEvents, readReferenceYaml, referenceYamlSchema as schema,
	type MappingNode, type Node } from './reference-yaml.ts'

const tag = (name: string) => `tag:yaml.org,2002:${name}`

function yamlTags(node: Node, value: Tagged): void {
	if (value.type === 'mapping') {
		assert.equal(node.kind, 'mapping')
		assert.equal(node.items.length, value.value.length)
		for (const [index, [key, member]] of value.value.entries()) {
			const pair: MappingNode['items'][number] = node.items[index]
			assert.equal(pair.key.kind, 'scalar')
			assert.equal(pair.key.tag, tag('str'))
			assert.equal(pair.key.value, stringOf(key))
			yamlTags(pair.value, member)
		}
	} else if (value.type === 'sequence') {
		assert.equal(node.kind, 'sequence')
		assert.equal(node.items.length, value.value.length)
		value.value.forEach((member, index) => yamlTags(node.items[index], member))
	} else {
		assert.equal(node.kind, 'scalar')
		assert.equal(node.tag, tag(value.type === 'string' ? 'str' : value.type === 'instant' ? 'timestamp' : value.type))
	}
}

export function checkWriterYaml(input: Tagged, text: string): void {
	assert.equal(input.type, 'mapping')
	const empty = input.value.length === 0
	if (empty) {
		assert.deepEqual(loadAll(text, { schema }), [])
		assert.throws(() => readReferenceYaml(text), /input is empty/)
	} else {
		assert.ok(isDeepStrictEqual(readReferenceYaml(text), hostValue(input), { skipPrototype: true }), 'YAML value differs')
		const docs = eventsToAst(parseEvents(text, {}), { source: text, schema })
		assert.equal(docs.length, 1)
		assert.ok(docs[0].contents)
		yamlTags(docs[0].contents, input)
	}
}
