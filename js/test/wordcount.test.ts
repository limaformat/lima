import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript-classic'
import { originalSources } from '../scripts/wordcount.ts'

function valueDependency(statement: ts.Statement): string | undefined {
	if (ts.isImportDeclaration(statement)) {
		const clause = statement.importClause
		if (clause?.isTypeOnly) return
		const names = clause?.namedBindings
		if (!clause?.name && names && ts.isNamedImports(names) && names.elements.length &&
			names.elements.every(name => name.isTypeOnly)) return
	} else if (ts.isExportDeclaration(statement)) {
		if (statement.isTypeOnly || !statement.moduleSpecifier) return
		const names = statement.exportClause
		if (names && ts.isNamedExports(names) && names.elements.length && names.elements.every(name => name.isTypeOnly)) return
	} else return
	const specifier = statement.moduleSpecifier
	assert.ok(specifier && ts.isStringLiteral(specifier), 'Expected a string module specifier')
	return specifier.text
}

test('js-yaml word-count buckets match the static value import graph', () => {
	const repo = resolve(import.meta.dirname, '../..')
	const manifest = JSON.parse(readFileSync(resolve(repo, 'js/scripts/wordcount.manifest.json'), 'utf8'))
	for (const entry of ['load', 'dump']) {
		const bucket = manifest.buckets[`js-yaml-${entry}`]
		const root = resolve(repo, bucket.root)
		const sources = originalSources(resolve(repo, bucket.sourceMap))
		const reachable = new Set([resolve(root, `${entry}.ts`)])
		for (const file of reachable) {
			const source = sources.get(file)
			assert.ok(source !== undefined, `Missing js-yaml source for ${file}`)
			for (const statement of ts.createSourceFile(file, source, ts.ScriptTarget.Latest).statements) {
				const dependency = valueDependency(statement)
				if (dependency !== undefined) reachable.add(resolve(dirname(file), dependency))
			}
		}
		const listed = bucket.entries.map(({ file }: { file: string }) => resolve(root, file))
		assert.deepStrictEqual(listed.sort(), [...reachable].sort(), `js-yaml ${entry} bucket`)
	}
})
