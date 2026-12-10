/**
 * Manual comparison of the Core inspection with non-strict parseCore on the same inputs; run
 * `bun bench/inspect.ts [--json]`. The inspection reads as parseCore does and then places every diagnostic, key and
 * scalar, so each pair of lines shows what the places cost. The pairs read the Core documents of the package
 * benchmark (documents.ts), its sweep of nested keys among them, and one document with warnings. Two more sweeps show
 * how the cost grows on one long line, with the count of flow items and of warnings after a supplementary character.
 * The sweeps say how these three shapes grow, and nothing of any other.
 */
import { inspectCore, parseCore } from '../src/index'
import { deepInput, manyKeys, mostlyReferenceFree, nearSizeLimit, nestedKeyCounts, nestedKeys, typical, wideArray } from './documents'
import { createBench, log, JSON_OUTPUT, type BenchResult } from './helpers'

const results: BenchResult[] = []
const bench = createBench(results)
const options = { strict: false, onWarning() {} }

function pair(name: string, input: string, iterations: number) {
	bench(`${name} — parseCore`, () => parseCore(input, options), iterations)
	bench(`${name} — inspectCore`, () => inspectCore(input), iterations)
}

const habits = `title: My Blog Post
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
`
pair('typical document (9 keys, no refs)', typical, 20000)
pair(`YAML habits (${inspectCore(habits).diagnostics.length} warnings)`, habits, 20000)
pair(`near document-size limit (${new TextEncoder().encode(nearSizeLimit).length}B)`, nearSizeLimit, 2000)
pair('max nesting depth (16 levels)', deepInput, 20000)
pair('128 top-level keys (Core boundary)', manyKeys, 5000)
pair('wide block array (1000 items)', wideArray, 2000)
pair('mostly reference-free tree, one nested reference', mostlyReferenceFree, 500)

log('\n--- key count (nested, short values to stay under the byte limit) ---')
for (const count of nestedKeyCounts) pair(`${count} nested keys`, nestedKeys(count), Math.max(50, Math.floor(20000 / count)))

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
