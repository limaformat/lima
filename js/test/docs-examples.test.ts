import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from '../dist/index.js'
import { corpusValuesEqual } from '../../corpus/runner/src/normalize.ts'

// Read the published examples themselves, keeping the newline before the closing fence.
const examples: Record<string, Record<string, unknown>[]> = {
	'front-matter.md': [
		{
			title: 'A morning in Lisbon', published: new Date('2026-11-02T00:00:00Z'), draft: false,
			tags: ['travel', 'photography'], place: { city: 'Lisbon', country: 'Portugal' },
			gallery: [{ file: 'harbour.jpg', caption: 'The harbour at dawn' }],
			summary: 'Photographs from the harbour and the hills above it.',
		},
		{ place: 'Lisbon', title: 'Notes from Lisbon', example: 'Notes from ${place}' },
	],
	'guide.md': [
		{
			title: 'A field guide', 'og:title': 'Field notes', 'cover/photo': 'jetty.jpg',
			contributors: [{ name: 'Ada', roles: ['writer', 'editor'] }, { name: 'Lee' }],
			details: { language: 'en', draft: false },
		},
		{
			title: "Don't panic", language: 'C#', subtitle: "The reader's guide",
			path: 'docs\\index', label: 'Section\tA',
		},
		{ caption: 'Along the pier\nat low tide.\n', summary: 'Along the pier at low tide.' },
		{
			city: 'Oslo', fare: 12.5, ticket: { city: 'Oslo', fare: 12.5 },
			caption: 'Fare for Oslo is 12.50', example: '${fare}',
		},
	],
}

for (const [file, expected] of Object.entries(examples)) {
	test('published Lima examples in ' + file, () => {
		const guide = readFileSync(new URL('../../docs/' + file, import.meta.url), 'utf8')
		const blocks = Array.from(guide.matchAll(/^```lima\r?\n([\s\S]*?)^```$/gm), match => match[1])
		assert.equal(blocks.length, expected.length)
		for (const [index, document] of blocks.entries())
			assert.ok(corpusValuesEqual(parse(document), expected[index]), document)
	})
}
