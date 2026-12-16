import { join } from 'node:path'
import { loadSuite } from './lima-2/suite.ts'

const usage = 'usage: bun src/lima-2.ts [--execute | --probe <command> [arguments...]]'

if (import.meta.main) {
	const args = process.argv.slice(2)
	const probe = args[0] === '--probe' ? args.slice(1) : undefined
	if (probe ? probe.length === 0 : args.length && !(args.length === 1 && args[0] === '--execute')) throw new Error(usage)
	const { cases, writerCases, spec, examples } = loadSuite(join(import.meta.dirname, '..', '..'))
	console.log(`Lima 2.1: ${cases.length + writerCases.length} cases, ${spec.rules.size} rules, ${examples.size} examples`)
	if (probe) {
		const { reportRun, runCorpus } = await import('./lima-2/protocol.ts')
		const { runWriterCorpus } = await import('./lima-2/writer-run.ts')
		const { generatedWriterCases } = await import('./lima-2/writer-generated.ts')
		const { checkWriterYaml } = await import('../../../compat/src/writer-yaml.ts')
		reportRun(probe, runCorpus(cases, probe))
		reportRun(probe, runWriterCorpus([...writerCases, ...generatedWriterCases()], { checkYaml: checkWriterYaml, command: probe }))
	} else if (args.length) {
		const { runModes } = await import('./lima-2/execute.ts')
		const binding = await import('./lima-2/typescript.ts')
		const { runWriterCorpus } = await import('./lima-2/writer-run.ts')
		const { checkWriterYaml } = await import('../../../compat/src/writer-yaml.ts')
		const failures = [...cases.flatMap(c => runModes(c, binding)), ...runWriterCorpus(writerCases, { checkYaml: checkWriterYaml }).failures]
		for (const failure of failures) console.error(failure)
		if (failures.length) process.exitCode = 1
	}
}
