#!/usr/bin/env bun
// Run from the checkout with the compat dependencies available. Network required.
import { execFileSync } from 'node:child_process'
import { glob, lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { comparisonValue, readReferenceYaml, YAMLException } from '../compat/src/reference-yaml.ts'
import { LimaError, parseCore } from '../js/src/index.ts'

const repositories = [
	'github/docs', 'mdn/content', 'kubernetes/website', 'gohugoio/hugoDocs', 'withastro/docs',
	'11ty/11ty-website', 'jekyll/jekyll', 'facebook/docusaurus', 'vercel/next.js',
]

export function extractBlock(source: string): string | undefined {
	// The survey's UTF-8 text reader consumed an optional initial BOM.
	const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source)
	return match ? match[1] + '\n' : undefined
}

export function classify(source: string): string {
	let yaml: unknown
	let yamlError: YAMLException | undefined
	try {
		yaml = readReferenceYaml(source)
	} catch (error) {
		if (!(error instanceof YAMLException)) throw error
		yamlError = error
	}

	let lima
	try {
		lima = parseCore(source, { strict: true })
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		if (yamlError) return 'both rejected'
		if (error.code === 'UNSUPPORTED_YAML') {
			if (/folded block scalar: ">-?"/.test(error.message)) return 'Lima rejected: folded > or >-'
			if (error.message.includes('unsupported YAML scalar:')) return 'Lima rejected: YAML-typed scalar'
			if (error.message.includes('plain YAML key')) return 'Lima rejected: plain YAML key'
		}
		return 'Lima rejected: ' + error.code
	}
	if (yamlError) return 'reference rejected'
	return isDeepStrictEqual(comparisonValue(lima), comparisonValue(yaml)) ? 'same value' : 'different value'
}

function git(cwd: string, args: string[]): string {
	return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 600_000 }).trim()
}

async function measure() {
	const counts: Record<string, number> = { 'same value': 0, 'different value': 0 }
	const revisions: Record<string, { revision: string; blocks: number }> = {}
	let total = 0

	for (const repo of repositories) {
		const directory = await mkdtemp(join(tmpdir(), 'lima-front-matter-'))
		try {
			git(directory, ['clone', '--quiet', '--depth', '1', '--no-tags', 'https://github.com/' + repo + '.git', '.'])
			const revision = git(directory, ['rev-parse', 'HEAD'])
			let blocks = 0
			for await (const path of glob('**/*.{md,mdx,markdown}', { cwd: directory, followSymlinks: false })) {
				if (path.includes('node_modules')) continue
				const file = join(directory, path)
				const stat = await lstat(file)
				if (!stat.isFile()) continue
				if (stat.size > 128 * 1024 * 1024) throw new Error('Markdown file exceeds survey read limit in ' + repo)
				const source = extractBlock(await readFile(file, 'utf8'))
				if (source === undefined) continue
				const outcome = classify(source)
				counts[outcome] = (counts[outcome] ?? 0) + 1
				blocks++
			}
			revisions[repo] = { revision, blocks }
			total += blocks
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	}
	console.log(JSON.stringify({ total, repositories: revisions, counts }, null, 2))
}

if (import.meta.main) await measure()
