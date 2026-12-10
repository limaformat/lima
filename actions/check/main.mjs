/**
 * The program of the action, which action.yml names as its main. The runner runs it with its own Node.js, in the
 * workspace of the job, and its exit status is that of the step.
 *
 * It is JavaScript, so that whatever Node.js the runner brings runs it, and it loads the TypeScript of the action only
 * once it has found that this Node.js can run the checker: one that is not older than the minimum that the engines of
 * cli/package.json state, and one that strips the types of TypeScript. Otherwise it ends with status 2 and a line that
 * says why. check.mts is what the action does: here it is handed the process.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The manifest of the command-line checker in the checkout of the action, which states the minimum of Node.js. */
const MANIFEST = join(import.meta.dirname, '..', '..', 'cli', 'package.json')

/** The TypeScript of the action. */
const CHECK = join(import.meta.dirname, 'check.mts')

const VERSION = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/

const messageOf = error => (error instanceof Error ? error.message : String(error))

/** The minimum of Node.js that the engines of the checker's manifest state, as `>=<major>.<minor>.<patch>`. */
function minimumNode() {
	let engine
	try {
		engine = JSON.parse(readFileSync(MANIFEST, 'utf8'))?.engines?.node
	} catch (error) {
		throw new Error(`could not read ${MANIFEST}: ${messageOf(error)}`)
	}
	const minimum = typeof engine === 'string' ? /^>=([0-9]+\.[0-9]+\.[0-9]+)$/.exec(engine)?.[1] : undefined
	if (minimum === undefined)
		throw new Error(`expected >=<major>.<minor>.<patch> as engines.node in ${MANIFEST}, found ${JSON.stringify(engine)}`)
	return minimum
}

/** Whether a version <major>.<minor>.<patch> is older than another, by its parts as numbers. */
function olderThan(version, minimum) {
	const given = VERSION.exec(version)
	const least = VERSION.exec(minimum)
	if (given === null || least === null) {
		throw new Error(`cannot compare ${JSON.stringify(version)} with ${JSON.stringify(minimum)}: ` +
			'a version is <major>.<minor>.<patch>')
	}
	for (const part of [1, 2, 3]) {
		if (Number(given[part]) !== Number(least[part])) return Number(given[part]) < Number(least[part])
	}
	return false
}

try {
	const minimum = minimumNode()
	if (olderThan(process.versions.node, minimum)) {
		throw new Error(`the runner is too old: its Node.js ${process.versions.node} is older than ${minimum}, ` +
			'which lima check needs')
	}
	let check
	try {
		check = await import('./check.mts')
	} catch (error) {
		// Without type stripping, as a job can ask for in NODE_OPTIONS, Node.js knows no extension .mts.
		const reason = process.features.typescript === false
			? 'this Node.js does not strip the types of TypeScript (process.features.typescript is false)'
			: messageOf(error)
		throw new Error(`could not load ${CHECK}: ${reason}`)
	}
	process.exitCode = await check.runAction({ environment: process.env, stdout: process.stdout, stderr: process.stderr })
} catch (error) {
	process.stderr.write(`lima check action: ${messageOf(error)}\n`)
	process.exitCode = 2
}
