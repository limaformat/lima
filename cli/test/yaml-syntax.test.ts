import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { yamlSyntaxCases } from '../../fixtures/yaml-syntax/cases.ts'
import { DOCUMENT_BYTES } from '../../js/src/limits.ts'
import { parseDocument } from '../../js/tooling/yaml-browser.mjs'
import { COMMAND, findingsOf, inTree, lima, native, page } from './run.ts'

test('reports YAML parser errors for the fixture under the YAML reader', () => {
	const cases = yamlSyntaxCases.map(([name, text, rejected], index) => ({ name, text, rejected, file: `case-${index}.md` }))
	inTree(Object.fromEntries(cases.map(({ file, text }) => [file, page(text)])), root => {
		const check = lima(root, 'check', '--format=json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		const findings = findingsOf(check)
		const crFiles = Object.fromEntries(cases.map(({ file, text }) => [file, page(text).replaceAll('\n', '\r')]))
		const cr = inTree(crFiles, crRoot => lima(crRoot, 'check', '--format=json'))
		assert.deepEqual([cr.status, cr.stderr], [check.status, check.stderr])
		const crFindings = findingsOf(cr)
		for (const { name, file, rejected } of cases) {
			const fileFindings = findings.filter(finding => finding.file === file)
			assert.deepEqual(crFindings.filter(finding => finding.file === file), fileFindings, name)
			const found = fileFindings.filter(({ ruleId }) => ruleId === 'yaml/syntax')
			assert.equal(found.length > 0, rejected, name)
			for (const { severity } of found) assert.equal(severity, 'error', name)
		}
		const forLima = lima(root, 'check', '--reader=lima', '--format=json')
		assert.equal(forLima.stderr, '')
		assert.ok(findingsOf(forLima).every(({ ruleId }) => ruleId !== 'yaml/syntax'))
	})
})

test('reports a duplicate after a supplementary character at its file line and code-point column', () => {
	const text = '\uFEFF---\r\nhead: Fine\r\nx: {😀: a, 😀: b}\r\n---\r\n'
	inTree({ 'page.md': text }, root => {
		const check = lima(root, 'check', '--format=json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		assert.deepEqual(findingsOf(check).filter(({ ruleId }) => ruleId === 'yaml/syntax'), [
			{ file: 'page.md', line: 3, column: 11, severity: 'error', ruleId: 'yaml/syntax', message: 'Map keys must be unique', hint: null },
		])
	})
})

test('fails for YAML syntax even when Lima reads a value and only warns', () => {
	inTree({ 'page.md': page('title: Chapter 1: Start') }, root => {
		const check = lima(root, 'check', '--format=json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		assert.deepEqual(findingsOf(check).map(({ ruleId, severity }) => [ruleId, severity]), [
			['lint/yaml-refused-plain', 'warning'], ['yaml/syntax', 'error'],
		])
		assert.deepEqual(lima(root, 'check', '--reader=lima'), { status: 0, stdout: '', stderr: '' })
	})
})

test('checks closed skill front matter as YAML, even under the Lima reader without a profile', () => {
	inTree({ 'demo/SKILL.md': page('title: "unclosed'), 'open.md': '---\ntitle: "unclosed\n' }, root => {
		const check = lima(root, 'check', '--reader=lima', '--profile=none', '--format=json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		assert.deepEqual(findingsOf(check).map(({ file, ruleId }) => [file, ruleId]), [
			[native('demo/SKILL.md'), 'INVALID_QUOTE'], [native('demo/SKILL.md'), 'yaml/syntax'], ['open.md', 'frontmatter/unclosed'],
		])
	})
})

test('a parser warning does not fail the check', () => {
	const text = 'title: !example Fine'
	const { errors, warnings } = parseDocument(text + '\n')
	assert.deepEqual(errors, [])
	assert.deepEqual(warnings.map(warning => warning.code), ['TAG_RESOLVE_FAILED'])
	inTree({ 'page.md': page(text) }, root => {
		const check = lima(root, 'check', '--format=json')
		assert.deepEqual([check.status, check.stderr], [0, ''])
		assert.deepEqual(findingsOf(check).map(({ ruleId, severity }) => [ruleId, severity]), [['UNSUPPORTED_YAML', 'warning']])
	})
})

test('parser logging variables leave the JSON report intact', () => {
	inTree({ 'page.md': page('title: Fine', 'title: Also fine') }, root => {
		const { error, status, stdout, stderr } = spawnSync(process.execPath, [COMMAND, 'check', '--format=json'], {
			cwd: root, encoding: 'utf8', env: { ...process.env, LOG_STREAM: '1', LOG_TOKENS: '1' }, timeout: 120_000,
		})
		if (error) throw error
		assert.deepEqual([status, stderr], [1, ''])
		assert.deepEqual(findingsOf({ status, stdout, stderr }).map(({ ruleId }) => ruleId), ['DUPLICATE_KEY', 'yaml/syntax'])
	})
})

test('checks YAML at the Lima document byte limit and skips YAML parsing above it', () => {
	const prefix = 'title: @home\n# 😀'
	const atLimit = prefix + ' '.repeat(DOCUMENT_BYTES - Buffer.byteLength(prefix + '\n'))
	inTree({ 'at.md': page(atLimit), 'over.md': page(atLimit + ' ') }, root => {
		const check = lima(root, 'check', '--format=json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		assert.deepEqual(findingsOf(check).map(({ file, ruleId }) => [file, ruleId]), [
			['at.md', 'lint/yaml-refused-plain'], ['at.md', 'yaml/syntax'], ['over.md', 'RESOURCE_LIMIT'],
		])
	})
})
