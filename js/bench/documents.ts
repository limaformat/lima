/**
 * The Core documents of the package benchmark (index.ts). The inspection benchmark (inspect.ts) reads the same ones,
 * so that its pairs compare with the package's numbers.
 */

export const typical = `title: My Blog Post
slug: my-blog-post
date: 2024-03-01T09:00:00Z
draft: false
author: Alice
tags: [javascript, webdev, tutorial]
excerpt: A short excerpt about the post, nothing fancy.
readingTime: 4.5
category: Engineering
`

export const nearSizeLimit =
	'value: ' + 'x'.repeat(16384) + '\n' +
	Array.from({ length: 3 }, (_, i) => `k${i}: ` + 'y'.repeat(16000)).join('\n') + '\n'

export const deepInput = 'a:\n' + Array.from({ length: 15 }, (_, i) => '  '.repeat(i + 1) + 'k:\n').join('') + '  '.repeat(16) + 'leaf: v\n'

export const manyKeys = Array.from({ length: 128 }, (_, i) => `k${i}: value${i}`).join('\n') + '\n'

export const wideArray = 'items:\n' + Array.from({ length: 1000 }, (_, i) => `  - item${i}`).join('\n') + '\n'

export const mostlyReferenceFree =
	'source: 42\nroot:\n' +
	Array.from({ length: 80 }, (_, group) =>
		`  group${group}:\n` + Array.from({ length: 10 }, (_, i) => `    inert${i}: value${group}_${i}`).join('\n')
	).join('\n') +
	'\n  active:\n    copy: ${source}\n'

/** The key-count sweep: nested, with short values to stay under the byte limit. */
export const nestedKeyCounts = [100, 200, 400, 800, 1600]
export const nestedKeys = (count: number): string =>
	'root:\n' + Array.from({ length: count }, (_, i) => `  k${i}: v${i}`).join('\n') + '\n'
