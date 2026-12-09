import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'js-yaml'
import { outputLines, PACKAGES, releaseOf, type ReadFile, type Release } from '../../scripts/release-tag.ts'

const root = join(import.meta.dirname, '../..')
const repository: ReadFile = (path) => readFileSync(join(root, path), 'utf8')

const pyproject = (project: string): string =>
	`[build-system]\nrequires = ["flit_core>=3.12,<4"]\n\n[project]\nname = "limaformat"\n${project}\n\n[tool.other]\nversion = "9.9.9"\n`
const cargo = (version: string): string =>
	`[package]\nname = "lima"\n${version}\nedition = "2021"\n\n[dev-dependencies]\nserde_json = { version = "1" }\n`

/** The manifests of a repository whose packages are at 2.1.0, the language server and Python at a release candidate. */
const manifests = (changed: Record<string, string> = {}): ReadFile => {
	const files: Record<string, string> = {
		'js/package.json': '{ "name": "@limaformat/lima", "version": "2.1.0" }',
		'editors/lsp/package.json': '{ "name": "@limaformat/lima-language-server", "version": "2.1.0-rc.1" }',
		'python/pyproject.toml': pyproject('version = "2.1.0rc1"'),
		'rust/Cargo.toml': cargo('version = "2.1.0"'),
		'go/go.mod': 'module github.com/limaformat/lima/go/v2\n\ngo 1.22\n',
		...changed,
	}
	return (path) => {
		const text = files[path]
		if (text === undefined) throw new Error(`the test has no ${path}`)
		return text
	}
}

const refuses = (tag: string, read: ReadFile, reason: string, workflow?: string) =>
	assert.throws(() => releaseOf(tag, read, workflow), { message: reason }, tag)

describe('a release tag', () => {
	test('releases the package of its prefix at the version of that package\'s manifest', () => {
		const released: [string, Release][] = [
			['v2.1.0', { directory: 'js', name: '@limaformat/lima', title: 'Lima', latest: true, version: '2.1.0', prerelease: false }],
			['lsp/v2.1.0-rc.1', { directory: 'editors/lsp', name: '@limaformat/lima-language-server', title: 'Lima language server', latest: false, version: '2.1.0-rc.1', prerelease: true }],
			['python/v2.1.0rc1', { directory: 'python', name: 'limaformat', title: 'Lima for Python', latest: false, version: '2.1.0rc1', prerelease: true }],
			['rust/v2.1.0', { directory: 'rust', name: 'lima', title: 'Lima for Rust', latest: false, version: '2.1.0', prerelease: false }],
			['go/v2.3.4', { directory: 'go', name: 'github.com/limaformat/lima/go/v2', title: 'Lima for Go', latest: false, version: '2.3.4', prerelease: false }],
		]
		assert.deepStrictEqual(released.map(([tag]) => tag.slice(0, tag.lastIndexOf('v') + 1)), PACKAGES.map((released) => released.prefix))
		for (const [tag, release] of released) assert.deepStrictEqual(releaseOf(tag, manifests()), release, tag)
	})

	test('releases nothing when it differs from the manifest', () => {
		refuses('v2.1.1', manifests(), 'the tag v2.1.1 is not v2.1.0, the version of js/package.json')
		refuses('v2.1.0-rc.1', manifests(), 'the tag v2.1.0-rc.1 is not v2.1.0, the version of js/package.json')
		refuses('v', manifests(), 'the tag v is not v2.1.0, the version of js/package.json')
		refuses('lsp/v2.1.0', manifests(), 'the tag lsp/v2.1.0 is not lsp/v2.1.0-rc.1, the version of editors/lsp/package.json')
		refuses('python/v2.1.0', manifests(), 'the tag python/v2.1.0 is not python/v2.1.0rc1, the version of python/pyproject.toml')
		refuses('rust/v2.1.00', manifests(), 'the tag rust/v2.1.00 is not rust/v2.1.0, the version of rust/Cargo.toml')
	})

	test('releases a Go module only under the path of its major version', () => {
		const withSuffix = 'go/go.mod names the module github.com/limaformat/lima/go/v2, but the tag '
		refuses('go/v3.0.0', manifests(), `${withSuffix}go/v3.0.0 releases github.com/limaformat/lima/go/v3`)
		refuses('go/v1.9.0', manifests(), `${withSuffix}go/v1.9.0 releases github.com/limaformat/lima/go`)
		refuses('go/v0.9.0', manifests(), `${withSuffix}go/v0.9.0 releases github.com/limaformat/lima/go`)
		assert.strictEqual(releaseOf('go/v2.0.0-rc.1', manifests()).prerelease, true)

		// Before major version 2 a module path has no suffix.
		const unsuffixed = manifests({ 'go/go.mod': 'module github.com/limaformat/lima/go // the first path\r\n\r\ngo 1.22\r\n' })
		for (const tag of ['go/v0.9.0', 'go/v1.0.0']) assert.strictEqual(releaseOf(tag, unsuffixed).name, 'github.com/limaformat/lima/go')
		refuses('go/v2.0.0', unsuffixed,
			'go/go.mod names the module github.com/limaformat/lima/go, but the tag go/v2.0.0 releases github.com/limaformat/lima/go/v2')
	})

	test('releases no Go module at a version that Go reads as a pseudo-version', () => {
		// What `go list -m` of Go 1.27 says of each as a tag of a repository: it looks for the revision at the end of
		// the first four and finds none, and it resolves the others, the release candidate among them, as the tag.
		const revision = '20261208000000-deadbeef0000'
		for (const version of [`2.0.0-${revision}`, `2.0.0-0.${revision}`, `2.1.1-0.${revision}`, `2.1.0-rc.1.0.${revision}`]) {
			refuses(`go/v${version}`, manifests(),
				`the version ${version} of the tag go/v${version} is a pseudo-version to Go, which reads a commit from it and not the tag`)
		}
		for (const version of ['2.1.0-rc.1', '2.0.0-rc.1', `2.1.0-${revision}`, `2.0.1-${revision}`, '2.0.0-2026120800000-deadbeef0000',
			'2.0.0-20261208000000-dead.beef', '2.1.0-rc.1.0', '2.1.1-0.20261208000000']) {
			assert.deepStrictEqual(releaseOf(`go/v${version}`, manifests()), { directory: 'go', name: 'github.com/limaformat/lima/go/v2',
				title: 'Lima for Go', latest: false, version, prerelease: true })
		}
		// Only Go reads a version this way.
		const elsewhere = manifests({ 'js/package.json': JSON.stringify({ version: `2.0.0-${revision}` }), 'rust/Cargo.toml': cargo(`version = "2.0.0-${revision}"`) })
		for (const prefix of ['v', 'rust/v']) assert.strictEqual(releaseOf(`${prefix}2.0.0-${revision}`, elsewhere).prerelease, true)
	})

	test('releases nothing in the workflow file of another registry', () => {
		const tags = ['v2.1.0', 'lsp/v2.1.0-rc.1', 'python/v2.1.0rc1', 'rust/v2.1.0', 'go/v2.3.4']
		const files = ['release.yml', 'release.yml', 'release-python.yml', 'release-rust.yml', 'release-go.yml']
		assert.deepStrictEqual(PACKAGES.map((released) => released.workflow), files)
		for (const [index, tag] of tags.entries()) {
			for (const file of [...new Set(files), 'ci.yml', '']) {
				if (file === files[index]) assert.deepStrictEqual(releaseOf(tag, manifests(), file), releaseOf(tag, manifests()), tag)
				else refuses(tag, manifests(), `the tag ${tag} is released by ${files[index]}, not by ${file}`, file)
			}
		}
		// A tag of no package is that first, whatever the file.
		refuses('vscode/v2.1.0', manifests(), 'the tag vscode/v2.1.0 is none of v<version>, lsp/v<version>, python/v<version>, ' +
			'rust/v<version> and go/v<version>', 'release.yml')
	})

	test('releases nothing under a prefix of no package', () => {
		const none = 'is none of v<version>, lsp/v<version>, python/v<version>, rust/v<version> and go/v<version>'
		for (const tag of ['', '2.1.0', 'V2.1.0', 'vscode/v2.1.0', 'docs/v2.1.0', 'python/2.1.0', 'rust/lima/v2.1.0',
			'refs/tags/v2.1.0', 'go/v2.1.0/extra', 'lsp/', '/v2.1.0']) {
			refuses(tag, manifests(), `the tag ${tag} ${none}`)
		}
	})

	test('releases nothing at a version that is not in its canonical form', () => {
		const semantic = 'is not <major>.<minor>.<patch> with an optional -<prerelease>'
		for (const version of ['2.1', '2.1.0.0', '02.1.0', '2.1.0-', '2.1.0-01', '2.1.0-rc..1', '2.1.0+build.5', 'v2.1.0',
			'1234567890123456.0.0', '2.1.0rc1', '']) {
			const npm = manifests({ 'js/package.json': JSON.stringify({ version }) })
			refuses(`v${version}`, npm, `the version ${version} of js/package.json ${semantic}`)
			const rust = manifests({ 'rust/Cargo.toml': cargo(`version = "${version}"`) })
			refuses(`rust/v${version}`, rust, `the version ${version} of rust/Cargo.toml ${semantic}`)
			refuses(`go/v${version}`, manifests(), `the version ${version} of the tag go/v${version} ${semantic}`)
		}
		for (const version of ['2.1', '02.1.0', '2.1.0-rc.1', '2.1.0rc', '2.1.0rc01', '2.1.0RC1', '2.1.0c1', '2.1.0.post1',
			'2.1.0.dev1', '2.1.0+local', '1!2.1.0']) {
			const python = manifests({ 'python/pyproject.toml': pyproject(`version = "${version}"`) })
			refuses(`python/v${version}`, python,
				`the version ${version} of python/pyproject.toml is not <major>.<minor>.<patch> with an optional a<n>, b<n> or rc<n>`)
		}
		for (const [version, prerelease] of [['2.1.0', false], ['2.1.0a1', true], ['2.1.0b12', true], ['0.0.0rc0', true]] as const) {
			const python = manifests({ 'python/pyproject.toml': pyproject(`version = "${version}"`) })
			assert.strictEqual(releaseOf(`python/v${version}`, python).prerelease, prerelease, version)
		}
		const longest = '123456789012345.0.0-0.a-b.1x'
		assert.strictEqual(releaseOf(`v${longest}`, manifests({ 'js/package.json': JSON.stringify({ version: longest }) })).prerelease, true)
	})

	test('releases nothing from a manifest that states its version in another way', () => {
		const stated = (path: string, text: string, tag: string, reason: string) => refuses(tag, manifests({ [path]: text }), reason)
		stated('js/package.json', '{ "version": 2 }', 'v2', 'expected a string as the version of js/package.json')
		stated('js/package.json', '[]', 'v2.1.0', 'expected a string as the version of js/package.json')
		stated('editors/lsp/package.json', 'version: 2.1.0', 'lsp/v2.1.0', 'editors/lsp/package.json is not JSON')

		const python = (found: number) => `expected one line version = "<string>" under [project] in python/pyproject.toml, found ${found}`
		stated('python/pyproject.toml', pyproject('dynamic = ["version"]'), 'python/v2.1.0', python(0))
		stated('python/pyproject.toml', pyproject("version = '2.1.0'"), 'python/v2.1.0', python(0))
		stated('python/pyproject.toml', pyproject('version = "2.1.0"\nversion = "2.1.1"'), 'python/v2.1.0', python(2))
		stated('python/pyproject.toml', '[tool.other]\nversion = "2.1.0"\n', 'python/v2.1.0', python(0))
		stated('rust/Cargo.toml', cargo('version.workspace = true'), 'rust/v2.1.0',
			'expected one line version = "<string>" under [package] in rust/Cargo.toml, found 0')

		stated('go/go.mod', 'go 1.22\n', 'go/v2.1.0', 'expected one line module <path> in go/go.mod, found 0')
		stated('go/go.mod', 'module a/v2\nmodule b/v2\n', 'go/v2.1.0', 'expected one line module <path> in go/go.mod, found 2')
	})

	test('is read from a manifest with either line ending and a comment after its version', () => {
		const crlf = (text: string): string => text.replaceAll('\n', '\r\n')
		const read = manifests({
			'python/pyproject.toml': crlf(pyproject('version   =   "2.1.0"   # the release')),
			'rust/Cargo.toml': crlf(cargo('version="2.1.0"')),
		})
		assert.strictEqual(releaseOf('python/v2.1.0', read).version, '2.1.0')
		assert.strictEqual(releaseOf('rust/v2.1.0', read).version, '2.1.0')
	})
})

describe('this repository', () => {
	// Each version by a reading of its own, which shares no code with the script.
	const stated = (path: string, pattern: RegExp): string => {
		const found = pattern.exec(repository(path))
		assert.ok(found, `${path} has no ${pattern}`)
		return found[1]!
	}
	const goMajor = stated('go/go.mod', /^module github\.com\/limaformat\/lima\/go\/v([0-9]+)$/m)
	const tags = [
		`v${JSON.parse(repository('js/package.json')).version}`,
		`lsp/v${JSON.parse(repository('editors/lsp/package.json')).version}`,
		`python/v${stated('python/pyproject.toml', /^version = "([^"]+)"$/m)}`,
		`rust/v${stated('rust/Cargo.toml', /^version = "([^"]+)"$/m)}`,
		`go/v${goMajor}.0.0`,
	]

	test('states every version where the script reads it, so the tag of each manifest as it stands is a release', () => {
		assert.deepStrictEqual(tags.map((tag) => releaseOf(tag, repository).directory), PACKAGES.map((released) => released.directory))
		refuses(`go/v${Number(goMajor) + 1}.0.0`, repository,
			`go/go.mod names the module github.com/limaformat/lima/go/v${goMajor}, but the tag go/v${Number(goMajor) + 1}.0.0 ` +
			`releases github.com/limaformat/lima/go/v${Number(goMajor) + 1}`)
	})

	const script = join(root, 'scripts/release-tag.ts')
	const run = (...values: string[]) => {
		const result = spawnSync(process.execPath, [script, ...values], { encoding: 'utf8', timeout: 60_000 })
		if (result.error) throw result.error
		return { status: result.status, stdout: result.stdout.split(/\r?\n/), stderr: result.stderr.trim() }
	}

	test('gets the outputs of a version job from the script, and a refusal as a failed step', () => {
		for (const [index, tag] of tags.entries()) {
			const released = { status: 0, stdout: [...outputLines(releaseOf(tag, repository)), ''], stderr: '' }
			assert.deepStrictEqual(run(tag), released, tag)
			assert.deepStrictEqual(run(tag, PACKAGES[index]!.workflow), released, tag)
		}
		assert.deepStrictEqual(run('vscode/v2.1.0'), {
			status: 1,
			stdout: [''],
			stderr: 'the tag vscode/v2.1.0 is none of v<version>, lsp/v<version>, python/v<version>, rust/v<version> and go/v<version>',
		})
		assert.deepStrictEqual(run(tags[0]!, 'release-python.yml'), {
			status: 1, stdout: [''], stderr: `the tag ${tags[0]} is released by release.yml, not by release-python.yml`,
		})
		assert.deepStrictEqual(run(`go/v${goMajor}.0.0-20261208000000-deadbeef0000`, 'release-go.yml').status, 1)
		assert.deepStrictEqual(run(`${tags[0]}-other`).status, 1)
		for (const wrong of [[], ['v2.1.0', 'release.yml', 'lsp/v2.1.0']]) {
			assert.deepStrictEqual(run(...wrong), { status: 2, stdout: [''], stderr: 'usage: bun scripts/release-tag.ts <tag> [<workflow file>]' })
		}
	})
})

interface Step {
	id?: string
	name?: string
	uses?: string
	run?: string
	if?: string
	with?: Record<string, unknown>
	env?: Record<string, string>
}

interface Job {
	needs?: string | string[]
	if?: string
	uses?: string
	environment?: string
	permissions?: Record<string, string>
	outputs?: Record<string, string>
	env?: Record<string, string>
	steps?: Step[]
}

interface Workflow {
	on: { push: { tags: string[] } }
	permissions: Record<string, string>
	jobs: Record<string, Job>
}

describe('the release workflows', () => {
	// One file per registry, and one for the Go module, which has none.
	const files = [...new Set(PACKAGES.map((released) => released.workflow))]
	const text = (file: string): string => repository(`.github/workflows/${file}`)
	const workflows = new Map(files.map((file) => [file, load(text(file)) as Workflow]))
	const jobsOf = (file: string): Record<string, Job> => workflows.get(file)!.jobs
	const stepsOf = (file: string): [string, Step][] =>
		Object.entries(jobsOf(file)).flatMap(([name, job]) => (job.steps ?? []).map((step): [string, Step] => [name, step]))
	const action = (step: Step): string => (step.uses ?? '').split('@')[0]!
	const needs = (job: Job): string[] => [job.needs ?? []].flat()
	/** The order of jobs and of `needs` means nothing to GitHub, so names compare as sets. */
	const sameNames = (actual: string[], expected: string[], message: string) =>
		assert.deepStrictEqual([...actual].sort(), [...expected].sort(), message)
	/** Every job that must have succeeded before this one starts. */
	const before = (file: string, name: string): Set<string> => {
		const found = new Set<string>()
		const visit = (job: string) => {
			for (const needed of needs(jobsOf(file)[job]!)) {
				if (!found.has(needed)) {
					found.add(needed)
					visit(needed)
				}
			}
		}
		visit(name)
		return found
	}
	// A workflow with archives builds, attests and uploads them. The Go module has none.
	const registryJob: Record<string, string | undefined> = {
		'release.yml': 'npm', 'release-python.yml': 'pypi', 'release-rust.yml': 'crates', 'release-go.yml': undefined,
	}
	const withArchives = files.filter((file) => registryJob[file] !== undefined)

	test('are one file for each registry, which no other kind of package shares', () => {
		assert.deepStrictEqual(Object.keys(registryJob), files)
		const kinds = new Map<string, Set<string>>()
		for (const released of PACKAGES) kinds.set(released.workflow, (kinds.get(released.workflow) ?? new Set()).add(released.kind))
		assert.deepStrictEqual([...kinds].map(([file, held]) => [file, ...held]),
			[['release.yml', 'npm'], ['release-python.yml', 'python'], ['release-rust.yml', 'rust'], ['release-go.yml', 'go']])
		// ci.yml is the gate, which every one of them calls. It publishes nothing: it has no environment and no token.
		assert.deepStrictEqual(readdirSync(join(root, '.github/workflows')).sort(), ['ci.yml', ...files].sort())
		assert.doesNotMatch(text('ci.yml').replace(/^\s*#.*$/gm, ''), /environment|id-token|contents: write/)
	})

	test('start for the tags of their own packages and for nothing else', () => {
		for (const file of files) {
			const own = PACKAGES.filter((released) => released.workflow === file).map((released) => `${released.prefix}*`)
			assert.deepStrictEqual(workflows.get(file)!.on, { push: { tags: own } }, file)
		}
	})

	test('ask the script first what the tag releases in this file, and go by its outputs alone', () => {
		const outputs = Object.keys(releaseOf('v2.1.0', manifests()))
		for (const file of files) {
			const version = jobsOf(file).version!
			assert.strictEqual(version.needs, undefined, file)
			assert.deepStrictEqual(version.steps!.at(-1),
				{ id: 'version', run: `bun scripts/release-tag.ts "$GITHUB_REF_NAME" ${file} >> "$GITHUB_OUTPUT"` }, file)
			assert.deepStrictEqual(version.outputs, Object.fromEntries(outputs.map((name) => [name, `\${{ steps.version.outputs.${name} }}`])), file)
			for (const name of Object.keys(jobsOf(file))) {
				if (name !== 'version') assert.ok(before(file, name).has('version'), `${file}: ${name} runs after version`)
			}
			const used = new Set([...text(file).matchAll(/needs\.version\.outputs\.(\w+)/g)].map((use) => use[1]!))
			assert.deepStrictEqual([...used].filter((name) => !outputs.includes(name)), [], file)
			assert.deepStrictEqual(outputs.filter((name) => !used.has(name)), [], file)
		}
	})

	test('run the gate, build, attest and only then publish, each job after the one before it has succeeded', () => {
		for (const file of files) {
			const jobs = jobsOf(file)
			assert.deepStrictEqual({ needs: jobs.check!.needs, uses: jobs.check!.uses }, { needs: 'version', uses: './.github/workflows/ci.yml' }, file)
			const publishing = Object.keys(jobs).filter((name) => jobs[name]!.environment !== undefined)
			const registry = registryJob[file]
			if (registry === undefined) {
				sameNames(Object.keys(jobs), ['version', 'check', 'github'], file)
				sameNames(needs(jobs.github!), ['version', 'check'], file)
				sameNames(publishing, ['github'], file)
			} else {
				sameNames(Object.keys(jobs), ['version', 'check', 'build', 'attest', 'github', registry], file)
				sameNames(needs(jobs.build!), ['version', 'check'], file)
				sameNames(needs(jobs.attest!), ['build'], file)
				for (const name of publishing) sameNames(needs(jobs[name]!), ['version', 'build', 'attest'], `${file}: ${name}`)
				sameNames(publishing, ['github', registry], file)
			}
			// A job runs when the jobs it needs have succeeded, unless a condition of its own says otherwise.
			for (const [name, job] of Object.entries(jobs)) assert.strictEqual(job.if, undefined, `${file}: ${name}`)
			assert.doesNotMatch(text(file), /continue-on-error|always\(\)|cancelled\(\)|failure\(\)/, file)
		}
	})

	test('grant nothing by default, and an OIDC token of the environment to the registry job alone', () => {
		const read = { contents: 'read' }
		for (const file of files) {
			assert.deepStrictEqual(workflows.get(file)!.permissions, {}, file)
			const granted = Object.fromEntries(Object.entries(jobsOf(file)).map(([name, job]) => [name, [job.permissions, job.environment]]))
			const registry = registryJob[file]
			assert.deepStrictEqual(granted, registry === undefined
				? { version: [read, undefined], check: [read, undefined], github: [{ contents: 'write' }, 'release'] }
				: {
					version: [read, undefined],
					check: [read, undefined],
					build: [read, undefined],
					attest: [{ 'id-token': 'write', attestations: 'write' }, undefined],
					github: [{ contents: 'write' }, 'release'],
					[registry]: [{ contents: 'read', 'id-token': 'write' }, 'release'],
				}, file)
		}
	})

	test('hand the artifact on by its ID, so that no other upload of its name is attested or published', () => {
		for (const file of withArchives) {
			const jobs = jobsOf(file)
			assert.strictEqual(jobs.build!.outputs!.artifact, '${{ steps.upload.outputs.artifact-id }}', file)
			const uploads = jobs.build!.steps!.filter((step) => action(step) === 'actions/upload-artifact')
			assert.deepStrictEqual(uploads.map((step) => step.id), ['upload'], file)
			// The step after the upload stops the build when the upload gave no ID.
			const checked = jobs.build!.steps!.at(-1)!
			assert.deepStrictEqual(checked.env, { ARTIFACT: '${{ steps.upload.outputs.artifact-id }}' }, file)
			assert.match(checked.run!, /^if \[\[ ! "\$ARTIFACT" =~ \^\[0-9\]\+\$ \]\]; then\n.*\n {2}exit 1\nfi\n$/, file)

			const downloads = stepsOf(file).filter(([, step]) => action(step) === 'actions/download-artifact')
			sameNames(downloads.map(([name]) => name), ['attest', 'github', registryJob[file]!], file)
			for (const [name, step] of downloads) {
				assert.deepStrictEqual(step.with, { 'artifact-ids': '${{ needs.build.outputs.artifact }}', path: 'package', 'merge-multiple': true }, `${file}: ${name}`)
				assert.ok(needs(jobs[name]!).includes('build'), `${file}: ${name} needs build`)
				// Nothing of the job reads the archives before they are downloaded and compared with their checksums.
				const steps = jobs[name]!.steps!
				const next = steps[steps.indexOf(step) + 1]!
				assert.match(next.run!, /sha256sum --check --strict SHA256SUMS/, `${file}: ${name}`)
				assert.deepStrictEqual(steps.slice(0, steps.indexOf(step)).filter((earlier) => earlier.run !== undefined), [], `${file}: ${name}`)
			}
		}
		assert.doesNotMatch(text('release-go.yml'), /artifact/)
	})

	test('take no tool from a cache that other runs write', () => {
		const tools = load(repository('.github/actions/tools/action.yml')) as { inputs: Record<string, unknown>; runs: { steps: Step[] } }
		assert.deepStrictEqual(Object.keys(tools.inputs), ['cache'])
		assert.strictEqual(tools.runs.steps[0]!.with!.cache, '${{ inputs.cache }}')
		for (const file of files) {
			const installed = stepsOf(file).filter(([, step]) => step.uses === './.github/actions/tools')
			assert.ok(installed.length > 0, file)
			for (const [name, step] of installed) assert.deepStrictEqual(step.with, { cache: false }, `${file}: ${name}`)
			// The gate is the one job that may: it publishes nothing and hands nothing on but whether it passed.
			assert.deepStrictEqual(Object.keys(jobsOf(file)).filter((name) => jobsOf(file)[name]!.uses !== undefined), ['check'], file)
			assert.doesNotMatch(text(file).replace(/^\s*#.*$/gm, ''), /cache: true|actions\/cache|setup-/, file)
		}
	})

	test('are the same jobs in every file but for the build and the registry', () => {
		const first = jobsOf(files[0]!)
		for (const file of files.slice(1)) {
			const jobs = jobsOf(file)
			assert.deepStrictEqual(jobs.check, first.check, file)
			assert.deepStrictEqual(load(JSON.stringify(jobs.version).replaceAll(file, files[0]!)), first.version, file)
			if (registryJob[file] !== undefined) {
				assert.deepStrictEqual(jobs.attest, first.attest, file)
				assert.deepStrictEqual(jobs.github, first.github, file)
			}
		}
	})

	test('give Cargo the token of crates.io through the provider that compares the upload with the attested crate', () => {
		const steps = jobsOf('release-rust.yml').crates!.steps!
		const publish = steps.at(-1)!
		assert.deepStrictEqual(publish.env, {
			NAME: '${{ needs.version.outputs.name }}',
			VERSION: '${{ needs.version.outputs.version }}',
			CRATES_IO_TOKEN: '${{ steps.auth.outputs.token }}',
		})
		assert.deepStrictEqual(publish.run!.split('\n').map((line) => line.trim()), [
			'install -m 755 python/scripts/crate_token.py "$RUNNER_TEMP/crate-token"',
			'provider=$(jq --compact-output --null-input --arg program "$RUNNER_TEMP/crate-token" --arg name "$NAME" \\',
			'--arg version "$VERSION" --arg crate "$GITHUB_WORKSPACE/package/$NAME-$VERSION.crate" \\',
			'\'[$program, $name, $version, $crate]\')',
			'cargo publish --locked --no-verify --manifest-path rust/Cargo.toml \\',
			'--config "registry.credential-provider=$provider"',
			'',
		])
		assert.strictEqual(action(steps.at(-2)!), 'rust-lang/crates-io-auth-action')
		assert.strictEqual(steps.at(-2)!.id, 'auth')
		// The token is in that one step, under a name that Cargo does not read, and Cargo is run nowhere else to publish.
		for (const file of files) {
			assert.strictEqual(text(file).split('steps.auth.outputs.token').length - 1, file === 'release-rust.yml' ? 1 : 0, file)
			const publishing = stepsOf(file).filter(([, step]) => step.run?.includes('cargo publish'))
			assert.deepStrictEqual(publishing, file === 'release-rust.yml' ? [['crates', publish]] : [], file)
			assert.doesNotMatch(text(file), /CARGO_REGISTRY_TOKEN|CARGO_REGISTRIES_/, file)
		}
		assert.ok(repository('python/scripts/crate_token.py').startsWith('#!/usr/bin/env python3\n'))
	})

	test('upload to PyPI what PyPI lacks of the attested archives, and nothing when it lacks none', () => {
		const steps = jobsOf('release-python.yml').pypi!.steps!
		const [asked, upload] = steps.slice(-2)
		assert.deepStrictEqual({ id: asked!.id, run: asked!.run, env: asked!.env }, {
			id: 'pypi',
			run: 'python3 -I python/scripts/pypi_missing.py https://pypi.org "$NAME" "$VERSION" package >> "$GITHUB_OUTPUT"',
			env: { NAME: '${{ needs.version.outputs.name }}', VERSION: '${{ needs.version.outputs.version }}' },
		})
		assert.strictEqual(action(upload!), 'pypa/gh-action-pypi-publish')
		assert.deepStrictEqual({ if: upload!.if, with: upload!.with }, { if: "steps.pypi.outputs.missing != '0'", with: { 'packages-dir': 'package' } })
		// That condition is the only one of a step: every other step of a release runs.
		for (const file of files) {
			assert.deepStrictEqual(stepsOf(file).filter(([, step]) => step.if !== undefined).map(([name]) => name),
				file === 'release-python.yml' ? ['pypi'] : [], file)
		}
	})

	test('build the Python archives with the script that CI builds them with, and check them alike', () => {
		const build = 'sh scripts/build-python.sh'
		const checks = ['python/scripts/check_archives.py', 'python/scripts/check_notices.py python', 'python/scripts/check_wheel.py']
		const release = jobsOf('release-python.yml').build!.steps!.map((step) => step.run ?? '')
		const ci = (load(text('ci.yml')) as Workflow).jobs.check!.steps!.map((step) => step.run ?? '')
		for (const runs of [release, ci]) {
			const built = runs.findIndex((run) => run.includes(build))
			const checked = runs.findIndex((run) => checks.every((check) => run.includes(check)))
			assert.ok(built >= 0 && checked >= built, 'builds, then checks')
			// No other step installs a build tool or builds.
			assert.deepStrictEqual(runs.filter((run) => /-m build|:build\b/.test(run)), [])
		}
	})

	test('check the license notices in the archives before the build uploads them', () => {
		for (const file of withArchives) {
			const steps = jobsOf(file).build!.steps!
			const checked = steps.findIndex((step) => step.run?.includes('python3 python/scripts/check_notices.py'))
			const uploaded = steps.findIndex((step) => action(step) === 'actions/upload-artifact')
			assert.ok(checked >= 0 && checked < uploaded, file)
		}
	})

	const actionFiles = [
		...readdirSync(join(root, '.github/workflows')).map((name) => `.github/workflows/${name}`),
		...readdirSync(join(root, '.github/actions')).map((name) => `.github/actions/${name}/action.yml`),
	]

	test('read no secret: a registry accepts the release by trusted publishing', () => {
		assert.deepStrictEqual(actionFiles.filter((path) => /\bsecrets\b/.test(repository(path))), [])
	})

	test('pin every action to a commit, with the version beside it, and to the same one in every file', () => {
		const uses = actionFiles.flatMap((path) => [...repository(path).matchAll(/^\s*(?:- )?uses: (.*)$/gm)].map((use) => `${path}: ${use[1]}`))
		assert.ok(uses.length > 30)
		const pinned = /: (?:\.\/\S+|[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+)$/
		assert.deepStrictEqual(uses.filter((use) => !pinned.test(use)), [])
		const pins = new Map<string, Set<string>>()
		for (const use of uses) {
			const [name, pin] = use.slice(use.indexOf(': ') + 2).split('@')
			if (pin !== undefined) pins.set(name!, (pins.get(name!) ?? new Set()).add(pin))
		}
		assert.deepStrictEqual([...pins].filter(([, held]) => held.size !== 1), [])
	})
})
