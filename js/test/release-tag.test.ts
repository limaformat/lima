import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

const refuses = (tag: string, read: ReadFile, reason: string) =>
	assert.throws(() => releaseOf(tag, read), { message: reason }, tag)

describe('a release tag', () => {
	test('releases the package of its prefix at the version of that package\'s manifest', () => {
		const released: [string, Release][] = [
			['v2.1.0', { kind: 'npm', directory: 'js', name: '@limaformat/lima', title: 'Lima', latest: true, version: '2.1.0', prerelease: false }],
			['lsp/v2.1.0-rc.1', { kind: 'npm', directory: 'editors/lsp', name: '@limaformat/lima-language-server', title: 'Lima language server', latest: false, version: '2.1.0-rc.1', prerelease: true }],
			['python/v2.1.0rc1', { kind: 'python', directory: 'python', name: 'limaformat', title: 'Lima for Python', latest: false, version: '2.1.0rc1', prerelease: true }],
			['rust/v2.1.0', { kind: 'rust', directory: 'rust', name: 'lima', title: 'Lima for Rust', latest: false, version: '2.1.0', prerelease: false }],
			['go/v2.3.4', { kind: 'go', directory: 'go', name: 'github.com/limaformat/lima/go/v2', title: 'Lima for Go', latest: false, version: '2.3.4', prerelease: false }],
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
	const run = (...tags: string[]) => {
		const result = spawnSync(process.execPath, [script, ...tags], { encoding: 'utf8', timeout: 60_000 })
		if (result.error) throw result.error
		return { status: result.status, stdout: result.stdout.split(/\r?\n/), stderr: result.stderr.trim() }
	}

	test('gets the outputs of the version job from the script, and a refusal as a failed step', () => {
		for (const tag of tags) {
			assert.deepStrictEqual(run(tag), { status: 0, stdout: [...outputLines(releaseOf(tag, repository)), ''], stderr: '' }, tag)
		}
		assert.deepStrictEqual(run('vscode/v2.1.0'), {
			status: 1,
			stdout: [''],
			stderr: 'the tag vscode/v2.1.0 is none of v<version>, lsp/v<version>, python/v<version>, rust/v<version> and go/v<version>',
		})
		assert.deepStrictEqual(run(`${tags[0]}-other`).status, 1)
		for (const wrong of [[], ['v2.1.0', 'lsp/v2.1.0']]) {
			assert.deepStrictEqual(run(...wrong), { status: 2, stdout: [''], stderr: 'usage: bun scripts/release-tag.ts <tag>' })
		}
	})

	const workflow = repository('.github/workflows/release.yml')
	const outputs = Object.keys(releaseOf(tags[0]!, repository))

	test('starts the release workflow for the tags of its packages and no others', () => {
		const patterns = /^ {4}tags: \[(.*)\]$/m.exec(workflow)
		assert.ok(patterns, 'release.yml names its tags on one line')
		assert.deepStrictEqual(patterns[1]!.split(', '), PACKAGES.map((released) => `'${released.prefix}*'`))
	})

	test('hands every output of the script to the jobs of the release workflow, which use no other', () => {
		const declared = [...workflow.matchAll(/^ {6}(\w+): \$\{\{ steps\.version\.outputs\.(\w+) \}\}$/gm)]
		assert.deepStrictEqual(declared.map((output) => output[1]), outputs)
		assert.deepStrictEqual(declared.map((output) => output[2]), outputs)
		const used = new Set([...workflow.matchAll(/needs\.version\.outputs\.(\w+)/g)].map((use) => use[1]!))
		assert.deepStrictEqual([...used].filter((name) => !outputs.includes(name)), [])
		assert.deepStrictEqual(outputs.filter((name) => !used.has(name)), [])
	})

	test('grants the release workflow nothing by default, and an OIDC token only to the attestation and the registry jobs', () => {
		assert.match(workflow, /^permissions: \{\}$/m)
		// A job starts at its name, two spaces in.
		const jobs = workflow.slice(workflow.indexOf('\njobs:\n')).split(/^ {2}(?=[\w-]+:$)/m).slice(1)
		const jobsWith = (line: RegExp) => jobs.filter((job) => line.test(job)).map((job) => job.slice(0, job.indexOf(':')))
		assert.deepStrictEqual(jobsWith(/^/), ['version', 'check', 'build', 'attest', 'github', 'npm', 'pypi', 'crates', 'go'])
		assert.deepStrictEqual(jobsWith(/^ {6}id-token: write$/m), ['attest', 'npm', 'pypi', 'crates'])
		assert.deepStrictEqual(jobsWith(/^ {6}contents: write$/m), ['github', 'go'])
		assert.deepStrictEqual(jobsWith(/^ {4}environment: release$/m), ['github', 'npm', 'pypi', 'crates', 'go'])
	})

	const files = [
		...readdirSync(join(root, '.github/workflows')).map((name) => `.github/workflows/${name}`),
		...readdirSync(join(root, '.github/actions')).map((name) => `.github/actions/${name}/action.yml`),
	]

	test('reads no secret in a workflow: a registry accepts the release by trusted publishing', () => {
		assert.deepStrictEqual(files.filter((path) => /\bsecrets\b/.test(repository(path))), [])
	})

	test('pins every action of its workflows to a commit, with the version beside it', () => {
		const uses = files.flatMap((path) => [...repository(path).matchAll(/^\s*(?:- )?uses: (.*)$/gm)].map((use) => `${path}: ${use[1]}`))
		assert.ok(uses.length > 10)
		const pinned = /: (?:\.\/\S+|[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+)$/
		assert.deepStrictEqual(uses.filter((use) => !pinned.test(use)), [])
	})
})
