// The action of the command-line checker as GitHub reads it (actions/check/action.yml), the job that uses it in CI,
// and what cli/README.md says of it. The program that the action runs is tested as a program, with the command it
// builds (cli/test/action.test.ts), and the release workflows are held to their pins and to reading no secret together
// with this action (release-tag.test.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'js-yaml'

const root = join(import.meta.dirname, '../..')
const repository = (path: string): string => readFileSync(join(root, path), 'utf8')

interface Step {
	id?: string
	uses?: string
	run?: string
	'continue-on-error'?: boolean
	with?: Record<string, unknown>
	env?: Record<string, unknown>
}

interface Action {
	inputs: Record<string, { description?: string; default?: unknown; required?: boolean }>
	outputs: Record<string, { description?: string; value?: string }>
	runs: Record<string, unknown>
}

interface Job {
	strategy: { matrix: { os: string[] } }
	steps: Step[]
}

const action = load(repository('actions/check/action.yml')) as Action
const manifest = JSON.parse(repository('cli/package.json')) as { version: string; engines: { node: string } }

describe('the action of the command-line checker', () => {
	test('takes the paths, the excluded paths, the reader, the profile and fail-on-warnings, with the defaults of the command', () => {
		// An empty input is one that the command line does without: the working directory, no excluded path, and the
		// default reader and profile.
		assert.deepStrictEqual(Object.entries(action.inputs).map(([name, input]) => [name, input.default, input.required]), [
			['paths', '', undefined],
			['exclude', '', undefined],
			['reader', '', undefined],
			['profile', '', undefined],
			['fail-on-warnings', 'false', undefined],
		])
		for (const [name, input] of Object.entries(action.inputs)) assert.ok(input.description, name)
	})

	// The runner runs the program with its own Node.js of that major version, and the job's Node.js is not touched: no
	// step sets one up, and nothing is installed.
	test('is a JavaScript action whose program runs on the major version of the minimum Node.js of the command', () => {
		const major = /^>=([0-9]+)\.[0-9]+\.[0-9]+$/.exec(manifest.engines.node)?.[1]
		assert.deepStrictEqual(action.runs, { using: `node${major}`, main: 'main.mjs' })
		assert.ok(existsSync(join(root, 'actions/check', action.runs.main as string)))
	})

	// The program writes the output of the step (cli/test/action.test.ts): a JavaScript action has no value for it.
	test('gives the exit status of the command as its one output', () => {
		assert.deepStrictEqual(Object.keys(action.outputs), ['exit-status'])
		assert.deepStrictEqual(Object.keys(action.outputs['exit-status']!), ['description'])
	})

	// The runner hands each input to the program in the environment, and no expression of the file is evaluated.
	test('has no expression, so that no input is written into anything', () => {
		assert.doesNotMatch(repository('actions/check/action.yml'), /\$\{\{/)
	})
})

describe('the job of CI that uses the action', () => {
	const jobs = (load(repository('.github/workflows/ci.yml')) as { jobs: Record<string, Job> }).jobs
	const steps = jobs.action!.steps
	const uses = steps.filter((step) => step.uses === './actions/check')
	const lines = (input: unknown): string[] => (input as string).split('\n').filter((path) => path !== '')
	const paths = (step: Step): string[] => lines(step.with!.paths)

	test('runs on every system that the gate runs on', () => {
		assert.deepStrictEqual(jobs.action!.strategy.matrix.os, jobs.check!.strategy.matrix.os)
		assert.strictEqual(jobs.action!.strategy.matrix.os.length, 3)
	})

	// As a workflow of another repository would: the runner's Node.js runs the action, and the job installs nothing.
	test('checks the repository out and sets up no tool before the action', () => {
		assert.deepStrictEqual(steps.filter((step) => step.uses !== undefined && step.uses !== './actions/check').map((step) => step.uses!.split('@')[0]),
			['actions/checkout'])
		assert.strictEqual(steps[0]!.uses!.split('@')[0], 'actions/checkout')
	})

	test('uses it on an error, on warnings alone, on those with fail-on-warnings, and without the errors, each on files of the repository', () => {
		assert.deepStrictEqual(uses.map((step) => [step.id, Object.keys(step.with!).sort()]), [
			['error', ['paths']],
			['warnings', ['paths']],
			['strict', ['fail-on-warnings', 'paths']],
			['excluded', ['exclude', 'paths']],
		])
		assert.strictEqual(uses[2]!.with!['fail-on-warnings'], true)
		assert.deepStrictEqual(uses.map(paths), [
			['actions/check/fixtures/error'],
			// Several paths, one on each line, and one of them with a space.
			['actions/check/fixtures/warnings/page.md', 'actions/check/fixtures/warnings/second page.md'],
			['actions/check/fixtures/warnings'],
			['actions/check/fixtures'],
		])
		// Several excluded paths, one on each line, and one of them with a space.
		const excluded = lines(uses[3]!.with!.exclude)
		assert.deepStrictEqual(excluded, ['actions/check/fixtures/error', 'actions/check/fixtures/left out'])
		for (const path of [...uses.flatMap(paths), ...excluded]) assert.ok(existsSync(join(root, path)), path)
	})

	// The statuses are those that the program ends with on these files (cli/test/action.test.ts). An incomplete check
	// ends with 2 and fails its step as an error does, so the outcomes alone do not tell the two apart.
	test('goes on after each use and then compares the outcomes and the exit statuses: 1, 0, 1 and 0', () => {
		for (const step of uses) assert.strictEqual(step['continue-on-error'], true, `the step ${step.id}`)
		const compared = steps.at(-1)!
		assert.ok(steps.indexOf(compared) > steps.indexOf(uses.at(-1)!))
		assert.deepStrictEqual(compared.env, {
			OUTCOMES: uses.map((step) => `\${{ steps.${step.id}.outcome }}`).join(' '),
			STATUSES: uses.map((step) => `\${{ steps.${step.id}.outputs.exit-status }}`).join(' '),
		})
		assert.ok(compared.run!.includes('if [ "$OUTCOMES" != \'failure success failure success\' ] || [ "$STATUSES" != \'1 0 1 0\' ]; then\n'))
		assert.strictEqual(compared['continue-on-error'], undefined)
	})

	// With --untracked-files=all git names each file of a directory that it ignores, so a file written into one shows.
	// A JavaScript action could add to the PATH of the later steps, as actions/setup-node does: this one does not.
	test('compares the workspace, file by file with the files that git ignores, and the PATH after the uses with those before them', () => {
		const noted = steps.find((step) => step.run?.startsWith('git status --porcelain --ignored --untracked-files=all > "$RUNNER_TEMP/workspace-before"\n'))!
		assert.ok(noted.run!.includes('printf \'%s\\n\' "$PATH" > "$RUNNER_TEMP/path-before"\n'))
		assert.ok(steps.indexOf(noted) < steps.indexOf(uses[0]!))
		const compared = steps.at(-1)!.run!
		assert.ok(compared.includes('if ! git status --porcelain --ignored --untracked-files=all | diff "$RUNNER_TEMP/workspace-before" -; then\n'))
		assert.ok(compared.includes('if ! printf \'%s\\n\' "$PATH" | diff "$RUNNER_TEMP/path-before" -; then\n'))
	})
})

describe('cli/README.md', () => {
	const readme = repository('cli/README.md')
	const section = /^## GitHub Actions\n([^]*?)^## /m.exec(readme)?.[1] ?? ''

	test('shows the action at the tag of the version that cli/package.json states, wherever it names a tag or a version', () => {
		assert.ok(section.includes(`\`\`\`yaml\n- uses: limaformat/lima/actions/check@cli/v${manifest.version}\n\`\`\`\n`))
		const tags = [...readme.matchAll(/cli\/v[0-9][0-9A-Za-z.-]*/g)].map((tag) => tag[0])
		assert.ok(tags.length >= 2)
		assert.deepStrictEqual(tags.filter((tag) => tag !== `cli/v${manifest.version}`), [])
		const versions = [...readme.matchAll(/@limaformat\/cli@([0-9][0-9A-Za-z.-]*)/g)].map((version) => version[1])
		assert.deepStrictEqual(versions.filter((version) => version !== manifest.version), [])
	})

	/** The rows of the table of the section whose first column has this heading: the name, and the cell after it. */
	const rows = (heading: string): string[][] => {
		const table = new RegExp(`^\\| ${heading} \\|.*\\n\\|[- |]+\\|\\n((?:\\|.*\\n)+)`, 'm').exec(section)?.[1] ?? ''
		return [...table.matchAll(/^\| `([a-z-]+)` \| ([^|]+) \|/gm)].map((row) => [row[1]!, row[2]!])
	}

	test('has a row for each input of the action, in the order of the action, with its default', () => {
		assert.deepStrictEqual(rows('Input').map(([name]) => name), Object.keys(action.inputs))
		// A default that is not empty is the text of the action's.
		for (const [name, shown] of rows('Input')) {
			const stated = action.inputs[name!]!.default
			if (stated !== '') assert.strictEqual(shown, `\`${stated}\``, name)
		}
	})

	test('has a row for each output of the action', () => {
		assert.deepStrictEqual(rows('Output').map(([name]) => name), Object.keys(action.outputs))
	})
})
