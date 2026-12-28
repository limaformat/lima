// The package as a release packs it: what the archive holds, that its command runs from the unpacked archive alone,
// and that its documents say what the command does.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HELP } from '../src/arguments.ts'
import { COMMAND, inTree, lima, page } from './run.ts'

const PACKAGE = join(import.meta.dirname, '..')
const REPOSITORY = join(PACKAGE, '..')
const manifest = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8'))

function succeed(command: string, args: string[], cwd: string): string {
	const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120_000 })
	if (result.error) throw result.error
	assert.strictEqual(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`)
	return result.stdout
}

describe('the package', () => {
	test('names the command lima, the Node.js of the Lima package and the major version of Lima, and needs no other package', () => {
		const lima = JSON.parse(readFileSync(join(REPOSITORY, 'js', 'package.json'), 'utf8'))
		assert.deepStrictEqual(manifest.bin, { lima: 'dist/lima.js' })
		assert.strictEqual(manifest.engines.node, lima.engines.node)
		assert.strictEqual(manifest.version.split('.')[0], lima.version.split('.')[0])
		for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies'])
			assert.strictEqual(manifest[kind], undefined, kind)
	})

	test('the archive holds the command, the documents and the licenses, and the command runs from it alone', () => {
		const unpacked = mkdtempSync(join(tmpdir(), 'lima-cli-'))
		// Of the directory of the build, the archive holds the command and nothing that another build has left there:
		// here a directory that this test makes under a name of its own, which is all that it removes there.
		let leftOver
		try {
			leftOver = mkdtempSync(join(dirname(COMMAND), 'left-over-'))
			writeFileSync(join(leftOver, 'stray.js'), '')
			// The archive holds the command as it is built, without building it anew under the tests that run it.
			succeed('bun', ['pm', 'pack', '--ignore-scripts', '--destination', unpacked, '--quiet'], PACKAGE)
			const archives = readdirSync(unpacked)
			assert.strictEqual(archives.length, 1)
			// An npm archive holds its package in the directory package. The archive is named relative to the directory,
			// since a tar reads a colon in the name of an archive as a remote host.
			succeed('tar', ['-xzf', archives[0]], unpacked)
			const held = readdirSync(join(unpacked, 'package'), { recursive: true, withFileTypes: true })
				.filter(entry => entry.isFile()).map(entry => entry.name).sort()
			assert.deepStrictEqual(held, ['CHANGELOG.md', 'LICENSE', 'LICENSE-UNICODE', 'README.md', 'THIRD-PARTY-NOTICES.txt', 'lima.js', 'package.json'])
			const command = join(unpacked, 'package', manifest.bin.lima)
			assert.ok(readFileSync(command, 'utf8').startsWith('#!/usr/bin/env node\n'))
			assert.deepStrictEqual(readFileSync(command), readFileSync(COMMAND))
			assert.strictEqual(succeed(process.execPath, [command, '--version'], unpacked), `${manifest.version}\n`)
			inTree({ 'a.md': page('title: Fine') }, root => assert.strictEqual(succeed(process.execPath, [command, 'check'], root), ''))
		} finally {
			if (leftOver !== undefined) rmSync(leftOver, { recursive: true, force: true })
			rmSync(unpacked, { recursive: true, force: true })
		}
	})

	// Node.js strips the types of the source, and takes JSON only whole and with its type (src/main.ts).
	test('the command runs as its source has it too, with the version of the manifest', () => {
		assert.strictEqual(succeed(process.execPath, [join(PACKAGE, 'src', 'main.ts'), '--version'], PACKAGE), `${manifest.version}\n`)
	})

	test('the README shows the usage as the command writes it, and what the command writes for the example', () => {
		const readme = readFileSync(join(PACKAGE, 'README.md'), 'utf8')
		assert.ok(readme.includes('```text\n' + HELP + '```\n'), 'the usage')
		const example = /```markdown\n([^]*?)```\n/.exec(readme)
		assert.ok(example, 'the example')
		inTree({ 'page.md': example[1] }, root => {
			for (const [format, language] of [['text', 'text'], ['github', 'text'], ['json', 'json']]) {
				const { stdout } = lima(root, 'check', '--format', format)
				assert.ok(stdout !== '' && readme.includes('```' + language + '\n' + stdout + '```\n'), format)
			}
		})
	})

	test('every link of the README and the changelog into the repository names a file of it', () => {
		for (const document of ['README.md', 'CHANGELOG.md']) {
			const links = readFileSync(join(PACKAGE, document), 'utf8').matchAll(/https:\/\/github\.com\/limaformat\/lima\/(?:blob|tree)\/main\/([^#?)\s]+)/g)
			const paths = [...links].map(link => link[1])
			assert.ok(paths.length > 0, document)
			for (const path of paths) assert.ok(existsSync(join(REPOSITORY, path)), `${document}: ${path}`)
		}
	})
})
