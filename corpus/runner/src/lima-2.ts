import { join } from 'node:path'
import { loadSuite } from './lima-2/suite.ts'

const usage = 'usage: bun src/lima-2.ts [--execute | --probe <command> [arguments...]]'

if (import.meta.main) {
	const args = process.argv.slice(2)
	const probe = args[0] === '--probe' ? args.slice(1) : undefined
	if (probe ? probe.length === 0 : args.length && !(args.length === 1 && args[0] === '--execute')) throw new Error(usage)
	const { cases, spec, examples } = loadSuite(join(import.meta.dirname, '..', '..'))
	console.log(`Lima 2.1: ${cases.length} cases, ${spec.rules.size} rules, ${examples.size} examples`)
	if (probe) {
		const { runCorpus } = await import('./lima-2/protocol.ts')
		const { calls, failures, inexpressible } = runCorpus(cases, probe)
		for (const { feature, reason, ids } of inexpressible) {
			const shown = ids.length > 6 ? [...ids.slice(0, 6), '…'] : ids
			console.log(`not expressible, ${feature} (${reason}): ${ids.length} calls, ${shown.join('; ')}`)
		}
		const declined = inexpressible.reduce((sum, { ids }) => sum + ids.length, 0)
		console.log(`${probe.join(' ')}: ${calls} calls, ${failures.length} failed, ${declined} not expressible`)
		for (const failure of failures) console.error(failure)
		if (failures.length) process.exitCode = 1
	} else if (args.length) {
		const { runModes } = await import('./lima-2/execute.ts')
		const binding = await import('./lima-2/typescript.ts')
		const failures = cases.flatMap(c => runModes(c, binding))
		for (const failure of failures) console.error(failure)
		if (failures.length) process.exitCode = 1
	}
}
