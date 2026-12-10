/**
 * The command `lima`. The package builds this module to `dist/lima.js`, which is the program: it has no programmatic
 * API. Findings go to standard output, and everything else to standard error.
 */
import { basename, dirname } from 'node:path'
import { version } from '../package.json'
import { HELP, parseCommand, UsageError, type CheckCommand } from './arguments.ts'
import { checkText, readText } from './check.ts'
import { reasonOf, selectFiles } from './files.ts'
import type { Finding } from './finding.ts'
import { onOneLine, reporters } from './report.ts'

// The file of a skill, also where the file system knows no case. Without the u flag, i folds the ASCII letters only.
const SKILL_FILE = /^skill\.md$/i

const complain = (message: string) => process.stderr.write(`lima: ${message}\n`)

/** Check the files and write what was found. The result is the exit status. */
async function check(command: CheckCommand): Promise<number> {
	let incomplete = false
	const problem = (path: string, reason: string) => {
		incomplete = true
		complain(onOneLine(`${path}: ${reason}`))
	}
	const findings: Finding[] = []
	for (const { path, name } of await selectFiles(command.paths, problem)) {
		let source
		try {
			source = await readText(path)
		} catch (error) {
			problem(name, reasonOf(error))
			continue
		}
		const skill = command.profile === 'skills' || command.profile === undefined && SKILL_FILE.test(basename(path))
		for (const finding of checkText(source, skill ? basename(dirname(path)) : undefined)) findings.push({ file: name, ...finding })
	}
	process.stdout.write(reporters[command.format](findings))
	// Warnings are advisory: they are shown, and they fail a run only on request.
	const failed = findings.some(finding => finding.severity === 'error' || command.failOnWarnings)
	return incomplete ? 2 : failed ? 1 : 0
}

async function main(args: string[]): Promise<number> {
	const command = parseCommand(args)
	if (command.kind === 'check') return check(command)
	process.stdout.write(command.kind === 'help' ? HELP : `${version}\n`)
	return 0
}

// The status is set and the process ends on its own, so that all of the output is written first.
try {
	process.exitCode = await main(process.argv.slice(2))
} catch (error) {
	if (error instanceof UsageError) complain(`${onOneLine(error.message)}\nSee lima --help`)
	else complain(`internal error: ${error instanceof Error ? error.stack : error}`)
	process.exitCode = 2
}
