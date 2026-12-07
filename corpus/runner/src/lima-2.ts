import { join } from 'node:path'
import { loadSuite } from './lima-2/suite.ts'

if (import.meta.main) {
	const args = process.argv.slice(2)
	if (args.length && !(args.length === 1 && args[0] === '--execute')) throw new Error('usage: bun src/lima-2.ts [--execute]')
	const { cases, spec } = loadSuite(join(import.meta.dirname, '..', '..'))
	console.log(`Lima 2.0: ${cases.length} cases, ${spec.rules.size} rules, ${spec.examples.size} examples`)
	if (args.length) {
		const { runModes, disputedNonStrict } = await import('./lima-2/execute.ts')
		const binding = await import('../../../js/src/index.ts')
		for (const id of disputedNonStrict.keys()) {
			if (!cases.some(c => c.id === id)) throw new Error(`missing disputed case: ${id}`)
			console.log(`Expected corpus disagreement (non-strict): ${id}`)
		}
		const failures = cases.flatMap(c => runModes(c, binding))
		for (const failure of failures) console.error(failure)
		if (failures.length) process.exitCode = 1
	}
}
