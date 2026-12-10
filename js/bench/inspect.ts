/**
 * Manual comparison of the Core inspection with non-strict parseCore on the same inputs; run
 * `bun bench/inspect.ts [--json]`. The inspection reads as parseCore does and then places every diagnostic and scalar,
 * so each pair of lines shows what the places cost. The sweeps check that this stays linear, also on one long line.
 */
import { inspectCore, parseCore } from '../src/index'
import { createBench, log, JSON_OUTPUT, type BenchResult } from './helpers'

const results: BenchResult[] = []
const bench = createBench(results)
const options = { strict: false, onWarning() {} }

function pair(name: string, input: string, iterations: number) {
	bench(`${name} — parseCore`, () => parseCore(input, options), iterations)
	bench(`${name} — inspectCore`, () => inspectCore(input), iterations)
}

pair('typical document (9 keys)', `title: My Blog Post
slug: my-blog-post
date: 2024-03-01T09:00:00Z
draft: false
author: Alice
tags: [javascript, webdev, tutorial]
excerpt: A short excerpt about the post, nothing fancy.
readingTime: 4.5
category: Engineering
`, 20000)
pair('YAML habits (9 keys, 6 warnings)', `title: My Blog Post
draft: True
date: 2024-03-01 09:00:00 +0100
tags: [javascript, webdev, tutorial,]
excerpt: >
  A short excerpt about the post,
  nothing fancy.
version: 1.10
author: &a Alice
editor: *a
title: Again
`, 20000)
pair('128 top-level keys', Array.from({ length: 128 }, (_, i) => `k${i}: value${i}`).join('\n') + '\n', 5000)
pair('wide block array (1000 items)', 'items:\n' + Array.from({ length: 1000 }, (_, i) => `  - item${i}`).join('\n') + '\n', 2000)
pair('near document-size limit, 4 strings', 'value: ' + 'x'.repeat(16384) + '\n' +
	Array.from({ length: 3 }, (_, i) => `k${i}: ` + 'y'.repeat(16000)).join('\n') + '\n', 2000)

log('\n--- nested keys ---')
for (const count of [400, 800, 1600, 3200]) {
	pair(`${count} nested keys`, 'root:\n' + Array.from({ length: count }, (_, i) => `  k${i}: v${i}`).join('\n') + '\n',
		Math.max(50, Math.floor(20000 / count)))
}
log('\n--- flow items on one line, after a supplementary character ---')
for (const count of [1000, 2000, 4000, 8000]) {
	pair(`${count} flow items`, 'r: [😀, ' + Array.from({ length: count }, (_, i) => `v${i}`).join(', ') + ']\n',
		Math.max(20, Math.floor(20000 / count)))
}
log('\n--- warnings on one line, after a supplementary character ---')
for (const count of [1000, 2000, 4000, 8000]) {
	pair(`${count} warnings`, 'r: [😀, ' + Array.from({ length: count }, () => 'True').join(', ') + ']\n',
		Math.max(20, Math.floor(20000 / count)))
}

if (JSON_OUTPUT) console.log(JSON.stringify(results, null, 2))
