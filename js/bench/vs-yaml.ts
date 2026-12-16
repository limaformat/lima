/**
 * Manual comparison of read and write speed on Core front matter. The
 * readers take the same document. The writers take the same value from
 * parseCore, with one Core round trip checked before timing.
 * Run `bun run bench:vs-yaml` from `js/`, or add `--json` for JSON output.
 */

import assert from 'node:assert/strict'
import { dump, load } from 'js-yaml'
import { log, JSON_OUTPUT, type BenchResult } from './helpers.ts'

type Lima = Pick<typeof import('../src/index.ts'), 'parseCore' | 'stringifyCore'>

function time(fn: () => void, iterations: number): number {
	const start = performance.now()
	for (let i = 0; i < iterations; i++) fn()
	return ((performance.now() - start) / iterations) * 1000
}

function result(name: string, samples: number[], iterations: number): BenchResult {
	samples.sort((a, b) => a - b)
	const medianUs = samples[Math.floor(samples.length / 2)]
	const p95Us = samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)]
	return {
		name, iterations, samples: samples.length, medianUs, p95Us,
		minUs: samples[0], maxUs: samples[samples.length - 1], opsPerSec: 1_000_000 / medianUs,
	}
}

function print(r: BenchResult): void {
	log(
		`${r.name.padEnd(60)} median ${r.medianUs.toFixed(2).padStart(9)} us/op  ` +
		`p95 ${r.p95Us.toFixed(2).padStart(9)} us/op  ${r.opsPerSec.toFixed(0).padStart(9)} ops/sec`
	)
}

// ── Representative frontmatter-shaped documents (Core-only) ─────────────

const documents = [[
	'typical blog post (9 keys, flat)',
	`title: My Blog Post
slug: my-blog-post
date: 2024-03-01T09:00:00Z
draft: false
author: Alice
tags: [javascript, webdev, tutorial]
excerpt: A short excerpt about the post, nothing fancy.
readingTime: 4.5
category: Engineering
`,
	20000
], [
	'nested author + block array of tags',
	`title: My Blog Post
date: 2024-03-01
draft: false
author:
  name: Alice
  email: alice@example.com
tags:
  - javascript
  - webdev
  - tutorial
`,
	20000
], [
	'SEO-heavy frontmatter (nested mapping, many string fields)',
	`title: My Blog Post
description: A longer description used for SEO meta tags and social previews.
seo:
  title: My Blog Post | My Site
  description: A longer description used for SEO meta tags and social previews.
  image: /images/my-blog-post/cover.png
  canonical: https://example.com/blog/my-blog-post
social:
  twitter: "@example"
  ogType: article
`,
	20000
], [
	'wide block array (50 tags)',
	'tags:\n' + Array.from({ length: 50 }, (_, i) => `  - tag${i}`).join('\n') + '\n',
	10000
], [
	'list of author objects (block sequence of mappings)',
	'authors:\n' +
		Array.from({ length: 10 }, (_, i) => `  - name: Author ${i}\n    email: author${i}@example.com`).join('\n') +
		'\n',
	10000
], [
	'many scalar keys, mixed types (50 keys)',
	Array.from({ length: 50 }, (_, i) =>
		i % 4 === 0 ? `key${i}: ${i}` : i % 4 === 1 ? `key${i}: value ${i}` : i % 4 === 2 ? `key${i}: ${i % 2 === 0}` : `key${i}: 2024-0${(i % 9) + 1}-01`
	).join('\n') + '\n',
	10000
]] as const

export function compareWithYaml({ parseCore, stringifyCore }: Lima, runtime: 'bun' | 'node'): void {
	const results: BenchResult[] = []
	const samples = runtime === 'bun' ? 25 : 9

	function compare(
		limaName: string, yamlName: string, iterations: number, runLima: () => void, runYaml: () => void,
	): void {
		for (let i = 0; i < Math.min(iterations, 1000); i++) {
			runLima()
			runYaml()
		}
		const limaSamples: number[] = []
		const yamlSamples: number[] = []
		const speedups: number[] = []
		for (let sample = 0; sample < samples; sample++) {
			// Alternate the first operation to reduce bias from JIT state,
			// CPU frequency changes, and background load.
			let limaUs: number, yamlUs: number
			if (sample % 2 === 0) {
				limaUs = time(runLima, iterations)
				yamlUs = time(runYaml, iterations)
			} else {
				yamlUs = time(runYaml, iterations)
				limaUs = time(runLima, iterations)
			}
			limaSamples.push(limaUs)
			yamlSamples.push(yamlUs)
			speedups.push(yamlUs / limaUs)
		}
		const lima = result(limaName, limaSamples, iterations)
		const yaml = result(yamlName, yamlSamples, iterations)
		results.push(lima, yaml)
		print(lima)
		print(yaml)
		if (runtime === 'bun') {
			speedups.sort((a, b) => a - b)
			log(`  → paired speedup min ${speedups[0].toFixed(2)}x, median ${speedups[Math.floor(speedups.length / 2)].toFixed(2)}x, max ${speedups[speedups.length - 1].toFixed(2)}x\n`)
		} else {
			log(`  → Lima is ${(yaml.medianUs / lima.medianUs).toFixed(2)}x the speed of js-yaml (median)\n`)
		}
	}

	const inputs = documents.map(([name, doc, iterations]) => {
		const value = parseCore(doc)
		assert.deepStrictEqual(parseCore(stringifyCore(value)), value, `Core round trip for ${name}`)
		return { name, doc, iterations, value }
	})
	for (const { name, doc, iterations } of inputs) {
		compare(`${name} — Lima (parseCore)`, `${name} — js-yaml (load)`, iterations,
			() => { parseCore(doc) }, () => { load(doc) })
	}
	for (const { name, iterations, value } of inputs) {
		compare(`${name} — Lima (stringifyCore)`, `${name} — js-yaml (dump)`, iterations,
			() => { stringifyCore(value) }, () => { dump(value) })
	}
	if (JSON_OUTPUT) console.log(JSON.stringify(results, null, 2))
}

if (import.meta.main) compareWithYaml(await import('../src/index.ts'), 'bun')
