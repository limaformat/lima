import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Alias, Document, YAMLSeq } from '../tooling/yaml-browser.mjs'
import { unresolvedAliasErrors, yamlSyntaxFindings } from '../tooling/yaml-syntax.ts'

test('reports every YAML error with its message and code-point column', () => {
	const text = 'head: Fine\r\nx: ["😀\\q\\z"]\r\n'
	assert.deepEqual(yamlSyntaxFindings(text, 'yaml'), [
		{ ruleId: 'yaml/syntax', severity: 'error', line: 2, column: 7, message: 'Invalid escape sequence \\q' },
		{ ruleId: 'yaml/syntax', severity: 'error', line: 2, column: 9, message: 'Invalid escape sequence \\z' },
	])
	assert.deepEqual(yamlSyntaxFindings(text, 'lima'), [])
})

test('checks one YAML document and leaves parser warnings out of the findings', () => {
	assert.deepEqual(yamlSyntaxFindings('title: !example Fine\n', 'yaml'), [])
	assert.deepEqual(yamlSyntaxFindings('a: b\n--- second\n', 'yaml'), [
		{ ruleId: 'yaml/syntax', severity: 'error', line: 2, column: 1,
			message: 'Source contains multiple documents; please use YAML.parseAllDocuments()' },
	])
})

test('keeps parser order and starts each column at the line break in mixed line endings', () => {
	const text = 'k: !<x @v\nlast: @else\rthird: @end\n'
	const reserved = 'Plain value cannot start with reserved character @'
	const expected = [
		[1, 8, reserved], [1, 4, 'Verbatim tags must end with a >'], [2, 7, reserved], [3, 8, reserved],
	]
	for (const input of [text, text.replace('\r', '\n'), text.replace('\r', '\n').replaceAll('\n', '\r\n')])
		assert.deepEqual(yamlSyntaxFindings(input, 'yaml').map(({ line, column, message }) => [line, column, message]), expected)
})

test('an alias needs a preceding anchor, including when the alias is a key', () => {
	const text = [
		'before: *name', 'first: &name one', '? *name', ': value', 'again: &name two', 'after: *name',
		'? *missing', ': value', 'self: &self [*self]', '? &key name', ': *key', '',
	].join('\n')
	assert.deepEqual(yamlSyntaxFindings(text, 'yaml').map(({ line, column, message }) => [line, column, message]), [
		[1, 9, 'Unresolved alias (the anchor must be set before the alias): name'],
		[7, 3, 'Unresolved alias (the anchor must be set before the alias): missing'],
	])
})

test('reports the parser error alone for an alias with no name', () => {
	assert.deepEqual(yamlSyntaxFindings('x: *\n', 'yaml'), [
		{ ruleId: 'yaml/syntax', severity: 'error', line: 1, column: 4, message: 'Alias cannot be an empty string' },
	])
})

test('checks the alias at the bottom of a document nested 100,000 levels deep', () => {
	// Build the document directly so the test exercises the whole walk even when the YAML parser exhausts its stack.
	const document = new Document()
	const alias = new Alias('missing')
	alias.range = [0, 8, 8]
	document.contents = alias
	for (let depth = 0; depth < 100_000; depth++) {
		const sequence = new YAMLSeq()
		sequence.items.push(document.contents)
		document.contents = sequence
	}
	assert.deepEqual(unresolvedAliasErrors(document).map(({ pos, message }) => [pos, message]), [
		[[0, 8], 'Unresolved alias (the anchor must be set before the alias): missing'],
	])
})

test('checks aliases without expanding them', () => {
	const aliases = Array<string>(101).fill('*name').join(', ')
	assert.deepEqual(yamlSyntaxFindings(`first: &name value\nothers: [${aliases}]\n`, 'yaml'), [])
})

test('duplicate numeric keys follow the parser’s JavaScript value comparison', () => {
	for (const text of ['1: a\n1.0: b\n', '9007199254740995: a\n9007199254740996: b\n'])
		assert.deepEqual(yamlSyntaxFindings(text, 'yaml'), [
			{ ruleId: 'yaml/syntax', severity: 'error', line: 2, column: 1, message: 'Map keys must be unique' },
		])
})
