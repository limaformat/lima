import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../dist/index.js'

/**
 * Runs the exact quickstart example shown in the repository README,
 * js/README.md, and docs/guide.md against the *built* public entry point
 * (not src/), since that's what a real consumer actually imports. Catches
 * a documented example silently going stale after a behavior change, the
 * same way published-docs-links.test.ts catches a documented link going
 * stale.
 */
describe('published quickstart example (README.md / js/README.md / docs/guide.md)', () => {
	it('parses the shared quickstart document to the documented shape', () => {
		const result = parse(`
title: My First Post
tags:
  - javascript
  - webdev
published: 2024-03-01
draft: false
`)

		assert.strictEqual(result.title, 'My First Post')
		assert.deepStrictEqual(result.tags, ['javascript', 'webdev'])
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).toISOString(), '2024-03-01T00:00:00.000Z')
		assert.strictEqual(result.draft, false)
	})

	it('splitFrontmatter recipe (docs/README.md "Parsing a whole Markdown file") round-trips a full file', () => {
		function splitFrontmatter(fileContent: string): { frontmatter: string; body: string } | null {
			const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?([\s\S]*)$/.exec(fileContent)
			if (!match) return null
			return { frontmatter: match[1], body: match[2] }
		}

		const file = '---\ntitle: My First Post\n---\n# My First Post\n\nBody content here.\n'
		const split = splitFrontmatter(file)
		assert.notStrictEqual(split, null)
		assert.strictEqual(split!.body, '# My First Post\n\nBody content here.\n')
		assert.deepStrictEqual(parse(split!.frontmatter), { __proto__: null, title: 'My First Post' })
	})
})
