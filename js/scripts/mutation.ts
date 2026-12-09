// Run from any directory of the Git checkout with Bun. The normal gate runs --baseline: it checks the inventory and
// that the unmutated suite passes in the campaign's copy.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { guardLoops, inventory } from './mutants.ts'

const root = resolve(import.meta.dirname, '../..')
const started = performance.now()
const args = process.argv.slice(2)
if (args.length && !(args.length === 1 && (args[0] === '--list' || args[0] === '--baseline')))
	throw new Error('Usage: bun js/scripts/mutation.ts [--list | --baseline]')
const { sources, mutants } = inventory(join(root, 'js/src'))
const entries = JSON.parse(readFileSync(join(import.meta.dirname, 'mutation-equivalents.json'), 'utf8'))
if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Expected a map of mutant IDs to reasons')
const equivalents = new Map<string, string>(Object.entries(entries))
const ids = new Set(mutants.map(m => m.id))
for (const [id, reason] of equivalents) {
	if (!ids.has(id) || typeof reason !== 'string' || !reason.trim() || /[\r\n]/.test(reason))
		throw new Error(`Stale or invalid mutation equivalence: ${id}`)
}

// The copy is the working tree as Git lists it: every tracked file and every new file that no ignore rule covers.
// A test may read any of them, and a list kept here would lack the next one.
// One file stays out: js/bunfig.toml demands full coverage of every Bun run in js/. The campaign runs single test
// files, and its mutants and loop guards leave lines unreached.
function copyWorkingTree(directory: string) {
	const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
		{ cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })
	for (const path of new Set(listed.split('\0'))) {
		// The index still lists a file that the working tree has deleted.
		if (path && path !== 'js/bunfig.toml' && existsSync(join(root, path))) cpSync(join(root, path), join(directory, path))
	}
	symlinkSync(join(root, 'js/node_modules'), join(directory, 'js/node_modules'), 'junction')
}

function runTests(cwd: string, path: string, baseline: Map<string, number>): string | undefined {
	const result = spawnSync(process.execPath, ['test', '--timeout', '120000', '--bail', '--only-failures', path], {
		cwd, encoding: 'utf8', timeout: 180_000, maxBuffer: 8 * 1024 * 1024,
		env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
	})
	if (result.error) throw result.error
	const output = result.stdout + result.stderr
	const loopLimit = /^Lima mutation loop limit$/m.test(output)
	if (loopLimit && !baseline.has(path)) throw new Error(`Unmutated suite exceeded the loop limit:\n${output}`)
	const failure = /^\(fail\) (.+)$/m.exec(output)
	if (result.status === 1 && failure && !/test timed out after|error between tests/i.test(output)) {
		if (!baseline.has(path)) throw new Error(`Unmutated test failure:\n${output}`)
		return failure[1].replace(/ \[\d+(?:\.\d+)?ms\]$/, '') + (loopLimit ? ' (loop limit)' : '')
	}
	const passed = /^\s*([1-9]\d*) pass\s*$/m.exec(output)
	if (result.status === 0 && !failure && passed && /^\s*0 fail\s*$/m.test(output)) {
		const count = Number(passed[1])
		const expected = baseline.get(path)
		if (expected !== undefined && count !== expected)
			throw new Error(`${path}: ${count} passing tests, expected ${expected}`)
		baseline.set(path, count)
		return
	}
	throw new Error(`Unexpected Bun test result (${result.status ?? result.signal}):\n${output}`)
}

function test(cwd: string, baseline: Map<string, number>) {
	// Catch lost sharing on a small tree before running the growth fixtures.
	const failure = runTests(cwd, './test/expansion.test.ts', baseline) ?? runTests(cwd, './test/conformance.test.ts', baseline)
	if (failure) return failure
	// Package entry-point tests must also execute the current mutant.
	execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json', '--noCheck'],
		{ cwd, timeout: 120_000 })
	return runTests(cwd, './test', baseline)
}

function campaign(baselineOnly: boolean) {
	const directory = mkdtempSync(join(tmpdir(), 'lima-mutations-'))
	try {
		copyWorkingTree(directory)
		const cwd = join(directory, 'js')
		const pristine = new Map<string, string>()
		for (const [file, source] of sources) {
			const guarded = guardLoops(file, source)
			writeFileSync(join(cwd, 'src', file), guarded)
			pristine.set(file, guarded)
		}
		const baseline = new Map<string, number>()
		test(cwd, baseline)
		if (baselineOnly) {
			console.log(`${mutants.length} mutants, ${equivalents.size} equivalence entries; ` +
				`the unmutated suite passes in the campaign's copy, ${baseline.get('./test')} tests`)
			return
		}
		let killed = 0, equivalent = 0, survived = 0, obsolete = 0
		for (const mutant of mutants) {
			const { file, start, end, after, id } = mutant
			const original = sources.get(file)!
			const path = join(cwd, 'src', file)
			writeFileSync(path, guardLoops(file, original.slice(0, start) + after + original.slice(end)))
			let failure
			try { failure = test(cwd, baseline) }
			catch (cause) { throw new Error(`Cannot classify ${id}`, { cause }) }
			writeFileSync(path, pristine.get(file)!)
			const reason = equivalents.get(id)
			let outcome
			if (failure) {
				killed++
				outcome = 'killed by ' + failure
				if (reason) { obsolete++; outcome += ' (obsolete equivalence)' }
			} else if (reason) {
				equivalent++
				outcome = 'equivalent: ' + reason
			} else {
				survived++
				outcome = 'SURVIVED'
			}
			console.log(`${id}  ${outcome}`)
		}
		const seconds = ((performance.now() - started) / 1000).toFixed(1)
		console.log(`${mutants.length} mutants, ${killed} killed, ${equivalent} equivalent, ${survived} unreviewed survivors in ${seconds}s`)
		if (obsolete) console.error(`${obsolete} obsolete equivalence entries`)
		if (survived || obsolete) process.exitCode = 1
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

if (args[0] === '--list') {
	for (const { id } of mutants) console.log(id)
	console.log(`${mutants.length} mutants, ${equivalents.size} equivalence entries`)
} else campaign(args[0] === '--baseline')
