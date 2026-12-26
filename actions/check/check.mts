/**
 * What the action does. main.mjs, the program that action.yml names, hands it the process that the runner starts with
 * its own Node.js in the workspace of the job, once it has found that this Node.js can run the checker.
 *
 * The action runs the checker from the source in its own checkout, in its own process: it loads `run` of
 * cli/src/lima.ts and the reporters of cli/src/report.ts, as cli/src/main.ts does, and the Node.js that runs the action
 * strips the types of TypeScript itself. GitHub fetches the whole repository at the ref that a workflow names, so the
 * action at the tag cli/v<version> runs the checker of that release, and the action at a commit the checker of that
 * commit. It installs nothing and builds nothing, and it leaves the job's PATH and Node.js as they are.
 *
 * The inputs arrive in the environment, as the runner hands them to a JavaScript action: INPUT_PATHS, INPUT_EXCLUDE,
 * INPUT_READER, INPUT_PROFILE and INPUT_FAIL-ON-WARNINGS. No shell reads one: each line of the paths and of the excluded paths is
 * one argument of the command as it is written, whatever it holds. A line ends with LF or with CRLF.
 *
 * The exit status is that of `lima check`, and the action writes it as the output `exit-status` of the step too, into
 * the file that the runner names as GITHUB_OUTPUT. What keeps the action from running the checker ends with status 2,
 * the status of a check that is incomplete, with the reason on standard error and without that output: a checker that
 * cannot be loaded is one.
 */
import { appendFileSync } from 'node:fs'

/** What the action is given by the process it runs in. */
export interface Runner {
	/** The environment of the process: the inputs of the action and the file of the outputs of the step. */
	readonly environment: Readonly<Record<string, string | undefined>>
	readonly stdout: NodeJS.WritableStream
	readonly stderr: NodeJS.WritableStream
}

/** The paths of an input that has one on each line. A line without a character is no path. */
const linesOf = (input: string): string[] => input.split(/\r?\n/).filter(path => path !== '')

/**
 * The arguments of `lima` for the inputs. The paths follow `--`, and an excluded path is one argument with its option,
 * so that a path with a hyphen at its start is a path in either place.
 */
function argumentsOf(paths: string, exclude: string, reader: string, profile: string, failOnWarnings: string): string[] {
	if (failOnWarnings !== 'true' && failOnWarnings !== 'false')
		throw new Error(`fail-on-warnings takes true|false, not ${JSON.stringify(failOnWarnings)}`)
	return [
		'check',
		'--format=github',
		// The command says which readers and profiles it takes.
		...(reader === '' ? [] : [`--reader=${reader}`]),
		...(profile === '' ? [] : [`--profile=${profile}`]),
		...(failOnWarnings === 'true' ? ['--fail-on-warnings'] : []),
		...linesOf(exclude).map(path => `--exclude=${path}`),
		'--',
		...linesOf(paths),
	]
}

/**
 * Runs the checker for the inputs in the environment, and gives the exit status of the action. Nothing runs where the
 * runner names no file for the outputs: the status of the checker would not be told.
 */
export async function runAction({ environment, stdout, stderr }: Runner): Promise<number> {
	// An input by its name, as `getInput` of @actions/core finds it: INPUT_ and the name in upper case, with `_` for a
	// space and a hyphen kept. Unlike `getInput`, the value is not trimmed, so a path is as it is written. One that is
	// not there is empty.
	const input = (name: string): string => environment[`INPUT_${name.replaceAll(' ', '_').toUpperCase()}`] ?? ''
	try {
		const file = environment.GITHUB_OUTPUT
		if (file === undefined || file === '') throw new Error('GITHUB_OUTPUT names no file for the outputs of the step')
		const args = argumentsOf(input('paths'), input('exclude'), input('reader'), input('profile'), input('fail-on-warnings'))
		// Loaded here, so that a checker that Node.js cannot load ends the action with status 2. As a program of its own,
		// it would end with status 1, the status of findings.
		const [{ run }, { reporters }, { default: manifest }] = await Promise.all([
			import('../../cli/src/lima.ts'),
			import('../../cli/src/report.ts'),
			import('../../cli/package.json', { with: { type: 'json' } }),
		])
		// A check takes as long as the repository is large: the workflow bounds the step with timeout-minutes, nothing here.
		const status = await run(args, { version: manifest.version, reporters, stdout, stderr })
		appendFileSync(file, `exit-status=${status}\n`)
		return status
	} catch (error) {
		stderr.write(`lima check action: ${error instanceof Error ? error.message : error}\n`)
		return 2
	}
}
