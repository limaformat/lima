// The action that runs the command in a workflow (actions/check): the command line that it makes of its inputs, the
// checker that it runs, the Node.js that it needs, and what the command says of the files that Lima's CI runs the
// action on. The runner runs main.mjs with its own Node.js. The tests run that program the same way, as a process under
// the runtime of the test, in this checkout or in one of their own whose cli/src/lima.ts stands for the checker. The
// Node.js that runs the action is the runtime of the tests, and a checkout of their own states the minimum that it is
// compared with. What action.yml itself says is tested where a YAML parser is (js/test/check-action.test.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inTree, page, type Run } from './run.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..')
const PROGRAM = 'actions/check/main.mjs'
const manifest = JSON.parse(readFileSync(join(REPOSITORY, 'cli', 'package.json'), 'utf8'))

/** The environment of a step: that of the tests, without the inputs and the file of the outputs of another step. */
const STEP = Object.fromEntries(Object.entries(process.env)
	.filter(([name]) => !name.startsWith('INPUT_') && name !== 'GITHUB_OUTPUT')) as Record<string, string>

/** The inputs as the runner hands them where a workflow sets none: each by its name, with the default of action.yml. */
const DEFAULTS = { INPUT_PATHS: '', INPUT_EXCLUDE: '', INPUT_READER: '', INPUT_PROFILE: '', 'INPUT_FAIL-ON-WARNINGS': 'false' }

/** Runs the program of the action in a checkout, from a working directory, in an environment. */
function program(checkout: string, env: Record<string, string>, cwd: string): Run {
	const { error, status, stdout, stderr } = spawnSync(process.execPath, [join(checkout, PROGRAM)], { cwd, env, encoding: 'utf8', timeout: 120_000 })
	if (error) throw error
	return { status, stdout, stderr }
}

/** How a run of the action ends, and the outputs that it leaves for its step. */
interface Ran extends Run {
	outputs: string
}

/**
 * Runs the action in a checkout with these inputs, by default from the checkout. The runner names the file that takes
 * the outputs of a step, which can hold earlier outputs: here it lies in a directory of its own.
 */
function action(checkout: string, inputs: Record<string, string>, { cwd = checkout, earlier = '', step = STEP } = {}): Ran {
	return inTree({ outputs: earlier }, (runner) => {
		const file = join(runner, 'outputs')
		const run = program(checkout, { ...step, ...DEFAULTS, GITHUB_OUTPUT: file, ...inputs }, cwd)
		return { ...run, outputs: readFileSync(file, 'utf8') }
	})
}

// A run of the checker in place of the command's: it writes its arguments and ends with the status that the test names.
const ECHO = [
	'export async function run(args, { stdout }) {',
	'\tstdout.write(JSON.stringify(args) + "\\n")',
	'\treturn Number(process.env.ECHO_STATUS ?? 0)',
	'}',
	'',
].join('\n')

/** A checkout of the action with this cli/package.json, whose checker is the run above. */
const checkoutWith = (stated: unknown = manifest): Record<string, string | Uint8Array> => ({
	'actions/check/main.mjs': readFileSync(join(REPOSITORY, PROGRAM)),
	'actions/check/check.mts': readFileSync(join(REPOSITORY, 'actions/check/check.mts')),
	'cli/package.json': JSON.stringify(stated),
	'cli/src/lima.ts': ECHO,
	'cli/src/report.ts': 'export const reporters = {}\n',
})

/** What the action runs for these inputs, and how the run ends, where the checker is the run above. */
const commandFor = (inputs: Record<string, string>, earlier = ''): Ran =>
	inTree(checkoutWith(), checkout => action(checkout, inputs, { earlier }))

/** The arguments that the action gives the command for these inputs. */
function argumentsFor(inputs: Record<string, string>): string[] {
	const { status, stdout, stderr } = commandFor(inputs)
	assert.deepStrictEqual([status, stderr], [0, ''])
	return JSON.parse(stdout)
}

describe('the command that the action runs', () => {
	test('is lima check with the github format, and by default nothing else: the defaults are those of the command', () => {
		assert.deepStrictEqual(argumentsFor({}), ['check', '--format=github', '--'])
	})

	test('has each line of the paths as one argument, whatever the line holds', () => {
		const paths = ['docs', 'my notes/a b.md', ' a space at each end ', '  ', '--help', '-x', '--', '$(touch injected)', '`id`', '$HOME', '%PATH%',
			'"double" \'single\'', 'a;b & c | d > e', '*.md', '~', 'é𝄞.md', 'back\\slash', 'C:\\docs\\page.md', 'tab\there', '#', '!']
		assert.deepStrictEqual(argumentsFor({ INPUT_PATHS: paths.join('\n') }), ['check', '--format=github', '--', ...paths])
		// A line break ends a path, and a line without a character is no path: a block of YAML ends with a line break.
		assert.deepStrictEqual(argumentsFor({ INPUT_PATHS: '\ndocs\n\nREADME.md\n\n' }), ['check', '--format=github', '--', 'docs', 'README.md'])
		// A line ends with CRLF as well, as in a list that a step wrote on Windows. A carriage return elsewhere is of the path.
		assert.deepStrictEqual(argumentsFor({ INPUT_PATHS: 'docs\r\n\r\nmy notes/a b.md\r\nREADME.md\r\n' }),
			['check', '--format=github', '--', 'docs', 'my notes/a b.md', 'README.md'])
		assert.deepStrictEqual(argumentsFor({ INPUT_PATHS: 'a\rb\nc\r\r\n' }), ['check', '--format=github', '--', 'a\rb', 'c\r'])
	})

	// The decision: a line of exclude is one path as it is written, as a line of paths is. With its option in one
	// argument, a line with a hyphen at its start is a path too, and nothing after the `=` is read as an option.
	test('has each line of exclude as one --exclude argument before the paths, whatever the line holds', () => {
		const excluded = ['content/drafts', 'my notes/a b', ' a space at each end ', '  ', '--help', '-x', '--', '--exclude=docs', '=', '$(touch injected)',
			'`id`', '$HOME', '%PATH%', '"double" \'single\'', 'a;b & c | d > e', '*.md', '~', 'é𝄞.md', 'back\\slash', 'C:\\docs\\drafts', 'tab\there', '#', '!']
		assert.deepStrictEqual(argumentsFor({ INPUT_EXCLUDE: excluded.join('\n'), INPUT_PATHS: 'docs\nREADME.md' }),
			['check', '--format=github', ...excluded.map(path => `--exclude=${path}`), '--', 'docs', 'README.md'])
		// The lines end as those of the paths do, and a line without a character is no path.
		assert.deepStrictEqual(argumentsFor({ INPUT_EXCLUDE: '\ncontent/drafts\r\n\r\nmy notes/a b\n\n' }),
			['check', '--format=github', '--exclude=content/drafts', '--exclude=my notes/a b', '--'])
		assert.deepStrictEqual(argumentsFor({ INPUT_EXCLUDE: 'a\rb\nc\r\r\n' }), ['check', '--format=github', '--exclude=a\rb', '--exclude=c\r', '--'])
		assert.deepStrictEqual(argumentsFor({ INPUT_PROFILE: 'none', 'INPUT_FAIL-ON-WARNINGS': 'true', INPUT_EXCLUDE: 'content/drafts' }),
			['check', '--format=github', '--profile=none', '--fail-on-warnings', '--exclude=content/drafts', '--'])
	})

	test('has the profile and --fail-on-warnings before the paths, where the inputs ask for them', () => {
		assert.deepStrictEqual(argumentsFor({ INPUT_PROFILE: 'skills', 'INPUT_FAIL-ON-WARNINGS': 'true', INPUT_PATHS: 'docs' }),
			['check', '--format=github', '--profile=skills', '--fail-on-warnings', '--', 'docs'])
		// The command says which profiles there are, so the action hands on what it is given, as one argument.
		for (const profile of ['none', 'other', '--help', 'a b'])
			assert.deepStrictEqual(argumentsFor({ INPUT_PROFILE: profile }), ['check', '--format=github', `--profile=${profile}`, '--'], profile)
	})

	test('hands the reader input to the command as a single option before the paths', () => {
		for (const reader of ['yaml', 'lima', 'other', '--help', 'a b'])
			assert.deepStrictEqual(argumentsFor({ INPUT_READER: reader, INPUT_PATHS: 'docs' }),
				['check', '--format=github', `--reader=${reader}`, '--', 'docs'], reader)
	})

	test('checks the workspace for the reader named by the action input', () => {
		inTree({ 'page.md': page('title: @home') }, cwd => {
			const yaml = action(REPOSITORY, { INPUT_READER: 'yaml' }, { cwd })
			assert.deepEqual([yaml.status, yaml.stderr, yaml.outputs], [1, '', 'exit-status=1\n'])
			assert.match(yaml.stdout, /title=lint\/yaml-refused-plain::/)
			assert.match(yaml.stdout, /^::error file=page\.md,line=2,col=8,title=yaml\/syntax::Plain value cannot start with reserved character @$/m)
			assert.deepEqual(action(REPOSITORY, { INPUT_READER: 'lima' }, { cwd }),
				{ status: 0, stdout: '', stderr: '', outputs: 'exit-status=0\n' })
		})
	})

	// The runner names an input of a JavaScript action as @actions/core reads it: a hyphen stays, a space becomes `_`.
	test('takes an input by the name that the runner gives it, with the hyphens of its name', () => {
		assert.deepStrictEqual(argumentsFor({ 'INPUT_FAIL-ON-WARNINGS': 'false', INPUT_FAIL_ON_WARNINGS: 'true' }), ['check', '--format=github', '--'])
		assert.deepStrictEqual(argumentsFor({ 'INPUT_FAIL-ON-WARNINGS': 'true', INPUT_FAIL_ON_WARNINGS: 'false' }),
			['check', '--format=github', '--fail-on-warnings', '--'])
	})

	test('is not run for a fail-on-warnings that is neither true nor false', () => {
		for (const given of ['', 'yes', 'True', '1', 'true ']) {
			assert.deepStrictEqual(commandFor({ 'INPUT_FAIL-ON-WARNINGS': given }),
				{ status: 2, stdout: '', stderr: `lima check action: fail-on-warnings takes true|false, not ${JSON.stringify(given)}\n`, outputs: '' }, given)
		}
	})

	// The output tells a workflow one failure of the step from another: an error is 1, an incomplete check 2.
	test('ends the action with its own exit status, which is the output exit-status of the step too', () => {
		for (const status of [0, 1, 2, 3]) {
			assert.deepStrictEqual(commandFor({ ECHO_STATUS: String(status) }),
				{ status, stdout: '["check","--format=github","--"]\n', stderr: '', outputs: `exit-status=${status}\n` })
		}
		// The file can hold an output of the step already, and keeps it.
		assert.strictEqual(commandFor({ ECHO_STATUS: '1' }, 'other=1\n').outputs, 'other=1\nexit-status=1\n')
	})

	// The decision: the action runs the checker of its own ref, as the source has it, and installs nothing. A workflow
	// runs the action in its workspace, which can hold a checker of its own, here one that ends with status 3.
	test('is the checker in the source of the checkout of the action, whatever the working directory holds', () => {
		const workspace = { 'cli/package.json': JSON.stringify(manifest), 'cli/src/lima.ts': 'export const run = async () => 3\n',
			'cli/src/report.ts': 'export const reporters = {}\n',
			[`node_modules/${manifest.name}/package.json`]: JSON.stringify(manifest), [`node_modules/${manifest.name}/${manifest.bin.lima}`]: 'process.exitCode = 3\n' }
		const run = inTree(checkoutWith(), checkout => inTree(workspace, cwd => action(checkout, { INPUT_PATHS: 'docs' }, { cwd })))
		assert.deepStrictEqual(run, { status: 0, stdout: '["check","--format=github","--","docs"]\n', stderr: '', outputs: 'exit-status=0\n' })
	})

	// The runner names the file of the outputs. Without it the command is not run: its status would not be told.
	test('is not run where the runner names no file for the outputs', () => {
		for (const runner of [{}, { GITHUB_OUTPUT: '' }] as Record<string, string>[]) {
			const untold = inTree(checkoutWith(), checkout => program(checkout, { ...STEP, ...DEFAULTS, ...runner }, checkout))
			assert.deepStrictEqual(untold, { status: 2, stdout: '', stderr: 'lima check action: GITHUB_OUTPUT names no file for the outputs of the step\n' })
		}
	})

	// Status 2 is that of a check that is incomplete, and 1 that of findings: no reason below ends with 1 or leaves an output.
	test('is not run where cli/package.json states no minimum of Node.js as >=<major>.<minor>.<patch>, and the action ends with status 2', () => {
		const stops = (files: Record<string, string | Uint8Array>, reason: RegExp) => {
			const { status, stdout, stderr, outputs } = inTree(files, checkout => action(checkout, {}))
			assert.deepStrictEqual([status, stdout, outputs], [2, '', ''], stderr)
			assert.match(stderr, reason)
		}
		for (const engines of [undefined, {}, { node: 24 }, { node: '' }, { node: '24.18.0' }, { node: '>=24' }, { node: '>= 24.18.0' }, { node: '^24.18.0' }, { node: '>=24.18.0 <25' }]) {
			stops(checkoutWith({ ...manifest, engines }),
				/^lima check action: expected >=<major>\.<minor>\.<patch> as engines\.node in .*package\.json, found [^\n]*\n$/)
		}
		stops(checkoutWith([]), /^lima check action: expected >=<major>\.<minor>\.<patch> as engines\.node in .*package\.json, found undefined\n$/)
		// A checkout without the manifest, as the action would be outside its repository.
		stops(Object.fromEntries(Object.entries(checkoutWith()).filter(([path]) => path !== 'cli/package.json')),
			/^lima check action: could not read .*package\.json: \S/)
		stops({ ...checkoutWith(), 'cli/package.json': '{' }, /^lima check action: could not read .*package\.json: \S/)
	})

	// As a program of its own, a checker that Node.js cannot load would end with status 1, the status of findings.
	test('is not run where the checker cannot be loaded, and the action ends with status 2 and one line, without an output', () => {
		const missing = Object.fromEntries(Object.entries(checkoutWith()).filter(([path]) => path !== 'cli/src/lima.ts'))
		for (const files of [missing, { ...checkoutWith(), 'cli/src/lima.ts': 'export function run(\n' }]) {
			const { status, stdout, stderr, outputs } = inTree(files, checkout => action(checkout, {}))
			assert.deepStrictEqual([status, stdout, outputs], [2, '', ''], stderr)
			assert.match(stderr, /^lima check action: [^\n]+\n$/)
		}
	})
})

/** Why this runtime strips types where NODE_OPTIONS turns that off, or false where it does not. */
function keepsStrippingTypes(): string | false {
	const { error, status, stdout, stderr } = spawnSync(process.execPath, ['-p', 'process.features.typescript'],
		{ env: { ...STEP, NODE_OPTIONS: '--no-experimental-strip-types' }, encoding: 'utf8', timeout: 120_000 })
	if (error) throw error
	// A runtime that refuses the option tells nothing about stripping: the test is not skipped for it.
	if (status !== 0) throw new Error(`the runtime ended with status ${status} for NODE_OPTIONS=--no-experimental-strip-types: ${stderr}`)
	const stated = stdout.trim()
	return stated === 'false' ? false : `this runtime strips types whatever NODE_OPTIONS says (process.features.typescript is ${stated})`
}

// The program compares the version of the Node.js that runs it, the runtime of the tests, with the minimum that
// cli/package.json states in its checkout, which here is one of the tests'. Each minimum is made of the version of the
// runtime, so that the comparison is tested whatever the runtime and the minimum of the command are.
describe('the Node.js that runs the action', () => {
	const running = process.versions.node
	const parts = running.split('.').map(Number)
	/** A version with the parts of the running one before an index, this part at the index, and each later part changed so. */
	const version = (index: number, part: number, later: (part: number) => number): string =>
		parts.map((value, at) => (at < index ? value : at === index ? part : later(value))).join('.')
	// Older by one part, with every later part larger: a later part counts only where the earlier ones are equal.
	const older = parts.flatMap((value, index) => (value > 0 ? [version(index, value - 1, later => later + 1)] : []))
	// Newer by one part, with every later part 0, and once more by a number whose text can sort first: 100 before 18.
	const newer = parts.flatMap((value, index) => [version(index, value + 1, () => 0), version(index, 10 ** String(value).length, () => 0)])

	/** How the action ends in a checkout whose cli/package.json states this minimum of Node.js. */
	const withMinimum = (minimum: string): Ran =>
		inTree(checkoutWith({ ...manifest, engines: { node: `>=${minimum}` } }), checkout => action(checkout, {}))

	test('runs the checker where it is the minimum that cli/package.json states, or newer', () => {
		for (const minimum of [running, ...older]) {
			assert.deepStrictEqual(withMinimum(minimum),
				{ status: 0, stdout: '["check","--format=github","--"]\n', stderr: '', outputs: 'exit-status=0\n' }, minimum)
		}
	})

	test('ends the action with status 2 and one line that names both versions where it is older than the minimum, and runs nothing', () => {
		for (const minimum of newer) {
			assert.deepStrictEqual(withMinimum(minimum), {
				status: 2, stdout: '', stderr: `lima check action: the runner is too old: its Node.js ${running} is older than ${minimum}, which lima check needs\n`, outputs: '',
			}, minimum)
		}
	})

	// A job can turn type stripping off for each Node.js of its steps, in NODE_OPTIONS. The program is JavaScript, so it runs.
	test('ends the action with status 2 and a line that says so where it does not strip types, and runs nothing', { skip: keepsStrippingTypes() }, () => {
		const { status, stdout, stderr, outputs } = action(REPOSITORY, {}, { step: { ...STEP, NODE_OPTIONS: '--no-experimental-strip-types' } })
		assert.deepStrictEqual([status, stdout, outputs], [2, '', ''], stderr)
		assert.match(stderr, /^lima check action: could not load .*check\.mts: this Node\.js does not strip the types of TypeScript \(process\.features\.typescript is false\)\n$/)
	})
})

// The files of the job in ci.yml that uses the action on three systems. Findings of theirs stand behind characters
// that are not ASCII, one of them outside the Basic Multilingual Plane, so the annotations of the job show how GitHub
// counts a column.
describe('the files that CI runs the action on', () => {
	const fixtures = 'actions/check/fixtures'
	const flow = (file: string) => `::error file=${file},line=3,col=25,title=INVALID_FLOW_SYNTAX::forbidden nested collection: "[1]"\n`
	const warnings = [
		`::warning file=${fixtures}/warnings/page.md,line=4,col=10,title=UNSUPPORTED_YAML::unsupported YAML scalar: "True". Quote the value or use Lima's spelling\n`,
		`::warning file=${fixtures}/warnings/page.md,line=3,col=25,title=lint/float-spelling::1.10 reads as the number 1.1. Quote the value if its spelling matters: "1.10"\n`,
		`::warning file=${fixtures}/warnings/second page.md,line=2,col=15,title=UNSUPPORTED_YAML::unsupported YAML scalar: "True". Quote the value or use Lima's spelling\n`,
	].join('')

	/** What the action writes for these inputs, and how it ends, in this checkout. */
	const checked = (inputs: Record<string, string>): Ran => action(REPOSITORY, inputs)

	test('have findings whose column in code points is neither that in UTF-16 code units nor that in bytes', () => {
		/** The column of a text in a line of a file by each count: code points, as the command counts, code units, bytes. */
		const columns = (file: string, line: number, text: string): number[] => {
			const whole = readFileSync(join(REPOSITORY, fixtures, file), 'utf8').split('\n')[line - 1]
			const before = whole.slice(0, whole.indexOf(text))
			return [[...before].length + 1, before.length + 1, Buffer.byteLength(before) + 1]
		}
		// The first of each is the column of the finding in what the action writes, below.
		assert.deepStrictEqual(columns('error/page.md', 3, '[1]'), [25, 26, 30])
		assert.deepStrictEqual(columns('warnings/page.md', 3, '1.10'), [25, 26, 30])
		assert.deepStrictEqual(columns('warnings/page.md', 4, 'True'), [10, 11, 14])
	})

	test('fail the step for the file with an error', () => {
		assert.deepStrictEqual(checked({ INPUT_PATHS: `${fixtures}/error` }), { status: 1, stdout: flow(`${fixtures}/error/page.md`), stderr: '', outputs: 'exit-status=1\n' })
	})

	test('pass the step for the files with warnings alone, and fail it with fail-on-warnings', () => {
		const paths = `${fixtures}/warnings/page.md\n${fixtures}/warnings/second page.md\n`
		assert.deepStrictEqual(checked({ INPUT_PATHS: paths }), { status: 0, stdout: warnings, stderr: '', outputs: 'exit-status=0\n' })
		assert.deepStrictEqual(checked({ INPUT_PATHS: paths, 'INPUT_FAIL-ON-WARNINGS': 'true' }),
			{ status: 1, stdout: warnings, stderr: '', outputs: 'exit-status=1\n' })
		// The directory holds no other file, so the job could name it as well.
		assert.deepStrictEqual(checked({ INPUT_PATHS: `${fixtures}/warnings` }), { status: 0, stdout: warnings, stderr: '', outputs: 'exit-status=0\n' })
	})

	// The use of the job that excludes: the two directories with an error are left out, and one has a space in its name.
	// Read as two paths at the space, the line would exclude nothing, and the error of its file would fail the step.
	test('pass the step for all of them without the two excluded directories, each of which holds an error', () => {
		const exclude = `${fixtures}/error\n${fixtures}/left out\n`
		assert.deepStrictEqual(checked({ INPUT_PATHS: fixtures, INPUT_EXCLUDE: exclude }), { status: 0, stdout: warnings, stderr: '', outputs: 'exit-status=0\n' })
		// Without the line of either, its error fails the step.
		for (const one of [`${fixtures}/error`, `${fixtures}/left out`]) {
			const { status, stdout, stderr } = checked({ INPUT_PATHS: fixtures, INPUT_EXCLUDE: one })
			assert.deepStrictEqual([status, stderr], [1, ''], one)
			assert.match(stdout, /^::error file=[^,]+\/page\.md,line=3,col=[0-9]+,title=INVALID_FLOW_SYNTAX::/m, one)
		}
		// A line with a hyphen at its start is a path that names nothing here, and no option of the command.
		assert.deepStrictEqual(checked({ INPUT_PATHS: `${fixtures}/warnings`, INPUT_EXCLUDE: '--fail-on-warnings' }), {
			status: 0, stdout: warnings, outputs: 'exit-status=0\n',
			stderr: 'lima: --exclude "--fail-on-warnings" names no file or directory, and nothing is left out for it. An excluded path is literal: no pattern is expanded\n',
		})
	})

	// As a workflow of another repository runs it: from that workspace, where the paths start. The PATH of the step is an
	// empty directory, so that a tool that the action looked for there, such as npm, would not be found.
	test('are checked from another workspace with nothing on PATH, which the action leaves as it was', () => {
		const files = { 'docs/page.md': readFileSync(join(REPOSITORY, fixtures, 'error/page.md')) }
		inTree({}, (empty) => {
			const step = { ...Object.fromEntries(Object.entries(STEP).filter(([name]) => name.toUpperCase() !== 'PATH')), PATH: empty }
			inTree(files, (workspace) => {
				const listed = () => readdirSync(workspace, { recursive: true, encoding: 'utf8' }).sort()
				const before = listed()
				assert.deepStrictEqual(action(REPOSITORY, { INPUT_PATHS: 'docs' }, { cwd: workspace, step }),
					{ status: 1, stdout: flow('docs/page.md'), stderr: '', outputs: 'exit-status=1\n' })
				assert.deepStrictEqual(listed(), before)
			})
		})
	})
})
