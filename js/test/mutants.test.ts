import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { copyWorkingTree, inventory, guardLoops } from '../scripts/mutants.ts'

test('mutant offsets select executable syntax across CRLF and supplementary characters', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-inventory-'))
	try {
		const source = "// x <= 1 && y\r\ntype T = '||' | '!'\r\nconst x = '🌱 + 1'; if (!x || x.length < 1) log(x)"
		writeFileSync(join(directory, 'example.ts'), source)
		writeFileSync(join(directory, 'types.d.ts'), 'declare const LIMIT: 1')
		const { mutants } = inventory(directory)
		assert.deepEqual(mutants.map(m => [source.slice(m.start, m.end), m.after]).sort(), [
			['!x', '(x)'], ['||', '&&'], ['<', '<='], ['log(x)', '{}'],
		].sort())
		writeFileSync(join(directory, 'example.ts'), source.replaceAll('\r\n', '\n'))
		assert.deepEqual(inventory(directory).mutants.map(m => m.id), mutants.map(m => m.id))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('loop counters preserve unbraced nested control flow and restart on each invocation', async () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-loops-'))
	try {
		const file = join(directory, 'loops.mjs')
		writeFileSync(file, guardLoops('loops.ts', `
			export function count(rows, columns) {
				let cells = 0
				if (rows) for (let r = 0; r < rows; r++)
					for (let c = 0; c < columns; c++) cells++
				else cells = -1
				return cells
			}`))
		const { count } = await import(pathToFileURL(file).href)
		assert.equal(count(0, 0), -1)
		assert.equal(count(512, 512), 512 * 512)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

// A checkout has its dependencies in js/node_modules as a directory, which the ignore rule covers, or as a link to
// where they were fetched, which Git lists as a new file. The copy links to them in both.
for (const dependencies of ['a directory', 'a link'] as const) {
	test(`the campaign's copy holds the working tree and links the dependencies, where they are ${dependencies}`, () => {
		const directory = mkdtempSync(join(tmpdir(), 'lima-copy-'))
		try {
			const [root, copy, fetched] = ['checkout', 'copy', 'fetched'].map(name => join(directory, name))
			for (const path of [join(root, 'js/src'), join(root, 'go'), join(root, 'compat'), copy, fetched])
				mkdirSync(path, { recursive: true })
			execFileSync('git', ['init', '--quiet', root], { timeout: 60_000 })
			writeFileSync(join(root, '.gitignore'), 'node_modules/\n')
			writeFileSync(join(root, 'js/src/reader.ts'), 'export {}\n')
			writeFileSync(join(root, 'js/bunfig.toml'), '[test]\n')
			writeFileSync(join(root, 'go/go.mod'), 'module example.com/lima\n')
			if (dependencies === 'a link') symlinkSync(fetched, join(root, 'js/node_modules'), 'junction')
			else mkdirSync(join(root, 'js/node_modules'))
			writeFileSync(join(root, 'js/node_modules/package.txt'), 'a dependency\n')
			// Keep the path in Git's listing even where Git treats a junction as an ignored directory.
			const compatLink = join(root, 'compat/node_modules')
			writeFileSync(compatLink, '')
			execFileSync('git', ['add', '--force', '--', 'compat/node_modules'], { cwd: root, timeout: 60_000 })
			rmSync(compatLink)
			symlinkSync(fetched, compatLink, 'junction')
			writeFileSync(join(fetched, 'compat.txt'), 'a compat dependency\n')

			// a repository of its own inside the working tree, which Git lists as its directory and does not enter
			const nested = join(root, 'editors/tools/grammar')
			mkdirSync(nested, { recursive: true })
			execFileSync('git', ['init', '--quiet', nested], { timeout: 60_000 })
			writeFileSync(join(nested, 'grammar.js'), 'module.exports = {}\n')

			copyWorkingTree(root, copy)
			assert.equal(existsSync(join(copy, 'editors/tools/grammar')), false)
			for (const path of ['.gitignore', 'js/src/reader.ts', 'go/go.mod'])
				assert.equal(readFileSync(join(copy, path), 'utf8'), readFileSync(join(root, path), 'utf8'), path)
			assert.equal(existsSync(join(copy, 'js/bunfig.toml')), false)
			assert.equal(readFileSync(join(copy, 'js/node_modules/package.txt'), 'utf8'), 'a dependency\n')
			assert.ok(lstatSync(join(copy, 'compat/node_modules')).isSymbolicLink())
			assert.equal(readFileSync(join(copy, 'compat/node_modules/compat.txt'), 'utf8'), 'a compat dependency\n')
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
}
