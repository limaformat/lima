// The template of the repository of the pre-commit hook (cli/pre-commit), which a release copies as it is into
// limaformat/lima-pre-commit and tags v<version>: the hook as pre-commit reads it, held to cli/package.json, and what
// the two READMEs show of it. The command is tested as a program, as the hook runs it with the entry, the args and the
// files that this test holds the template to, where the rule of a walk is (cli/test/pre-commit.test.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'js-yaml'

const root = join(import.meta.dirname, '../..')
const repository = (path: string): string => readFileSync(join(root, path), 'utf8')
const TEMPLATE = 'cli/pre-commit'

interface Manifest {
	name: string
	version: string
	bin: Record<string, string>
	engines: { node: string }
}

const manifest = JSON.parse(repository('cli/package.json')) as Manifest
const hooks = load(repository(`${TEMPLATE}/.pre-commit-hooks.yaml`)) as Record<string, unknown>[]

/**
 * What the hook states beside its name and its description, for the package of a manifest: pre-commit installs that
 * version of the package with the minimum Node.js of its engines, and runs the command of the package on the staged
 * files that a walk would take. No other member: pass_filenames stays true, so the hook gets the staged files and
 * no other.
 */
const hookOf = ({ name, version, bin, engines }: Manifest) => ({
	id: 'lima-check',
	entry: `${Object.keys(bin).join(' ')} check`,
	language: 'node',
	language_version: /^>=([0-9]+\.[0-9]+\.[0-9]+)$/.exec(engines.node)?.[1],
	additional_dependencies: [`${name}@${version}`],
	// After `--`, a staged file whose name starts with a hyphen is a path.
	args: ['--'],
	// The names that a walk takes, in a pattern that Python reads. Python takes these names with it and no other, which
	// a test has it show (cli/test/pre-commit.test.ts).
	files: '(?ai)\\.(?:md|markdown|mdx)\\Z',
	minimum_pre_commit_version: '4.7.0',
})

describe('the template of the pre-commit hook', () => {
	const { name, description, ...stated } = hooks[0]!

	// A release copies the directory as it is. With a package.json at its root, pre-commit would install the mirror
	// itself as a package, beside the command that the hook names.
	test('has the hooks, a README and the license of the repository, and no package of its own', () => {
		for (const file of ['.pre-commit-hooks.yaml', 'README.md', 'LICENSE']) assert.ok(existsSync(join(root, TEMPLATE, file)), file)
		assert.deepStrictEqual(readFileSync(join(root, TEMPLATE, 'LICENSE')), readFileSync(join(root, 'LICENSE')))
		assert.ok(!existsSync(join(root, TEMPLATE, 'package.json')))
	})

	test('has one hook, lima-check, of the version and the minimum Node.js that cli/package.json states', () => {
		assert.strictEqual(hooks.length, 1)
		assert.ok(typeof name === 'string' && name !== '' && typeof description === 'string' && description !== '')
		assert.deepStrictEqual(stated, hookOf(manifest))
		// The command that the tests of the package run as the hook runs it.
		assert.strictEqual(stated.entry, 'lima check')
	})

	// The comparison above is the check of the gate. It reads the manifest: a release that sets a version in
	// cli/package.json alone, or another minimum Node.js, fails it.
	test('is not the hook of another version or of another minimum Node.js', () => {
		assert.notDeepStrictEqual(stated, hookOf({ ...manifest, version: `${manifest.version}-next` }))
		assert.notDeepStrictEqual(stated, hookOf({ ...manifest, engines: { node: `${manifest.engines.node}0` } }))
	})
})

describe('the READMEs of the command and of the template', () => {
	const hook = hookOf(manifest)
	const readmes = ['cli/README.md', `${TEMPLATE}/README.md`]
	/** The configuration that a user copies: the hook at the tag of the mirror for the version of the package. */
	const configuration = '```yaml\nrepos:\n  - repo: https://github.com/limaformat/lima-pre-commit\n' +
		`    rev: v${manifest.version}\n    hooks:\n      - id: ${hook.id}\n` + '```\n'

	test('show the hook at the tag of the version that cli/package.json states, wherever they name a rev', () => {
		for (const path of readmes) {
			const readme = repository(path)
			assert.ok(readme.includes(configuration), path)
			const revs = [...readme.matchAll(/\brev: (\S+)/g)].map((rev) => rev[1])
			assert.deepStrictEqual(revs.filter((rev) => rev !== `v${manifest.version}`), [], path)
		}
		assert.match(repository('cli/README.md'), /^## pre-commit\n/m)
	})

	// The args of a configuration replace those of the hook, so the ones that the READMEs show end with `--` too. The
	// command is run with them as the hook runs it (cli/test/pre-commit.test.ts).
	test('show the args of a configuration that excludes a path, which end with -- as those of the hook do', () => {
		for (const path of readmes) {
			const shown = /```yaml\n( +- id: [^\n]+\n +args: [^\n]+\n)```\n/.exec(repository(path))?.[1]
			assert.ok(shown !== undefined, path)
			assert.deepStrictEqual(load(shown), [{ id: hook.id, args: ['--fail-on-warnings', '--exclude=content/drafts', ...hook.args] }], path)
		}
	})

	test('of the template links into the repository to files of it, and to the section of the command\'s README', () => {
		const readme = repository(`${TEMPLATE}/README.md`)
		const paths = [...readme.matchAll(/https:\/\/github\.com\/limaformat\/lima\/(?:blob|tree)\/main\/([^#?)\s]+)/g)].map((link) => link[1]!)
		assert.ok(paths.includes('cli/README.md') && paths.includes(TEMPLATE))
		for (const path of paths) assert.ok(existsSync(join(root, path)), path)
		assert.ok(readme.includes('https://github.com/limaformat/lima/blob/main/cli/README.md#pre-commit'))
	})
})

// Before a tag, a release runs the hook from a clone of the mirror, and writes the configuration of pre-commit for it
// with a command of Node.js (CONTRIBUTING.md). This test runs that command.
describe('the configuration that the smoke test of a release writes', () => {
	const script = /^node -e '([^']+)' \\\n {4}"\$mirror" "\$\(git -C "\$mirror" rev-parse HEAD\)" > \.pre-commit-config\.yaml$/m.exec(repository('CONTRIBUTING.md'))?.[1] ?? ''

	// A path with a space and a `#`, which starts a comment where the path is not quoted, and a path with a quote and a
	// backslash. A revision of digits alone, which is a number where it is not quoted. Characters beyond printable
	// ASCII, which not every reader of YAML takes as they stand: they are written as escapes.
	test('names the clone and the revision as they are, whatever their characters, in printable ASCII', () => {
		assert.notStrictEqual(script, '')
		const clones: [repo: string, rev: string][] = [['/tmp/release #2', '1234567890123456789012345678901234567890'], ['C:\\mirror of "lima"', '0f3a'],
			['/tmp/next\u0085line', '0f3a'], ['/tmp/delete\u007Fd', '0f3a'], ['/tmp/caf\u00E9 \u{1F600}', '0f3a']]
		for (const [repo, rev] of clones) {
			const written = spawnSync('node', ['-e', script, repo, rev], { encoding: 'utf8', timeout: 30_000 })
			assert.strictEqual(written.status, 0, repo)
			assert.deepStrictEqual(load(written.stdout), { repos: [{ repo, rev, hooks: [{ id: 'lima-check' }] }] }, repo)
			assert.match(written.stdout, /^[\x20-\x7E\n]+$/, repo)
		}
	})
})
