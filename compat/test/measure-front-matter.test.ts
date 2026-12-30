import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, extractBlock } from '../../scripts/measure-front-matter.ts'

test('survey extracts the leading fenced block and preserves its final line break', () => {
	assert.equal(extractBlock('---\r\nnote: |\r\n  text\r\n---\r\nbody\n'), 'note: |\r\n  text\n')
	assert.equal(extractBlock('\uFEFF---\n\n---\n'), '\n')
	assert.equal(extractBlock('body\n---\ntitle: late\n---\n'), undefined)
	assert.equal(extractBlock('---\ntitle: unfinished\n'), undefined)
})

test('survey classifies each block once against strict Core and the timestamp schema', () => {
	for (const [source, expected] of [
		['place: NO\nday: 2028-02-29\nitems: [null, -0]\nshell: ${literal}', 'same value'],
		['title: >-\n  some text\n', 'Lima rejected: folded > or >-'],
		['draft: True', 'Lima rejected: YAML-typed scalar'],
		['day: 2028-02-29 12:00:00 -0700', 'Lima rejected: INVALID_DATE'],
		['caption: "one\n  two"', 'Lima rejected: INVALID_QUOTE'],
		['place/name: coast', 'same value'],
		['place+name: coast', 'Lima rejected: plain YAML key'],
		['steps:\n  - Step one: mix', 'Lima rejected: plain YAML key'],
		['-places: coast', 'Lima rejected: plain YAML key'],
		['2 places: coast', 'Lima rejected: UNRECOGNIZED_LINE'],
		['-1: coast', 'Lima rejected: UNRECOGNIZED_LINE'],
		['colors: [red,\n  blue]', 'Lima rejected: INVALID_FLOW_SYNTAX'],
		['title: one\n  two', 'Lima rejected: INVALID_INDENTATION'],
		['key: open\nkey: closed', 'both rejected'],
		['\n', 'reference rejected'],
		['title: |\n  two\n  ^^words\n', 'different value'],
	]) assert.equal(classify(source), expected, source)
})
