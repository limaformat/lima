import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const nodeVersion = execFileSync('node', ['-p', 'process.version'], { encoding: 'utf8', timeout: 30_000 }).trim()
const release = nodeVersion.slice(1)
const [major, minor, patch] = release.split('.').map(Number)

function checkNodeVersion(requirement: string) {
	const packageDir = mkdtempSync(join(tmpdir(), 'lima-node-version-'))
	try {
		mkdirSync(join(packageDir, 'scripts'))
		const script = join(packageDir, 'scripts/check-node-version.cjs')
		copyFileSync(join(import.meta.dirname, '../scripts/check-node-version.cjs'), script)
		writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ engines: { node: requirement } }))
		const result = spawnSync('node', [script], { encoding: 'utf8', timeout: 30_000 })
		if (result.error) throw result.error
		return result
	} finally {
		rmSync(packageDir, { recursive: true, force: true })
	}
}

test('accepts the Node on PATH at the engine minimum', () => {
	const result = checkNodeVersion(`>=${release}`)
	assert.strictEqual(result.status, 0, result.stderr)
})

test('reports the engine minimum and the Node on PATH when Node is too old', () => {
	for (const requirement of [`>=${major + 1}.0.0`, `>=${major}.${minor}.${patch + 1}`]) {
		const result = checkNodeVersion(requirement)
		assert.strictEqual(result.status, 1)
		assert.ok(result.stderr.includes(`requires Node.js ${requirement}, found ${nodeVersion}`), result.stderr)
	}
})

test('reports an unsupported engines.node range', () => {
	for (const requirement of [`>=${major}`, `^${release}`]) {
		const result = checkNodeVersion(requirement)
		assert.strictEqual(result.status, 1)
		assert.ok(result.stderr.includes('engines.node in the form >=<major>.<minor>.<patch>'), result.stderr)
	}
})
