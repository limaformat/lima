import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { load } from 'js-yaml'
import { outputLines, PACKAGES, releaseOf, type ReadManifest, type Release } from '../../scripts/release-tag-lib.ts'

const root = join(import.meta.dirname, '../..')
const repository = (path: string): string => readFileSync(join(root, path), 'utf8')

// The manifests as their parsers read them: a TOML file as its tables, and go.mod as `go mod edit -json` prints it.
const pyproject = (project: Record<string, unknown>) =>
	({ 'build-system': { requires: ['flit_core>=3.12,<4'] }, project: { name: 'limaformat', ...project }, tool: { other: { version: '9.9.9' } } })
const cargo = (version: unknown) =>
	({ package: { name: 'lima', version, edition: '2021' }, 'dev-dependencies': { serde_json: { version: '1' } } })
const goMod = (module: string) => ({ Module: { Path: module }, Go: '1.22' })

/** A changelog as Keep a Changelog writes it: what is still unreleased, then a dated heading of each release. */
const changelog = (...releases: string[]): string =>
	`# Changelog\n\n## [Unreleased]\n\n${releases.map((release) => `## [${release}] — 2026-12-09\n\nA release.\n\n`).join('')}`

/**
 * The changelogs of the packages, read as their text. Each dates the version of its manifest below as its latest
 * release, and Go's the version of the tag that most tests give the module. The language server writes its headings
 * without brackets.
 */
const changelogs: Record<string, string> = {
	'js/CHANGELOG.md': changelog('2.1.0', '2.0.0'),
	'editors/lsp/CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n## 2.1.0-rc.1 — 2026-12-09\n\n## 2.0.0 — 2026-12-08\n',
	'cli/CHANGELOG.md': changelog('2.1.0'),
	'python/CHANGELOG.md': changelog('2.1.0rc1', '2.0.0'),
	'rust/CHANGELOG.md': changelog('2.1.0', '2.0.0'),
	'go/CHANGELOG.md': changelog('2.3.4', '2.0.0'),
}

/**
 * The files of a repository whose packages are at 2.1.0, the language server and Python at a release candidate: the
 * manifests as their parsers read them, and the changelogs.
 */
const manifests = (changed: Record<string, unknown> = {}): ReadManifest => {
	const parsed: Record<string, unknown> = {
		'js/package.json': { name: '@limaformat/lima', version: '2.1.0' },
		'editors/lsp/package.json': { name: '@limaformat/lima-language-server', version: '2.1.0-rc.1' },
		'cli/package.json': { name: '@limaformat/cli', version: '2.1.0' },
		'python/pyproject.toml': pyproject({ version: '2.1.0rc1' }),
		'rust/Cargo.toml': cargo('2.1.0'),
		'go/go.mod': goMod('github.com/limaformat/lima/go/v2'),
		...changelogs,
		...changed,
	}
	return (path) => {
		if (!(path in parsed)) throw new Error(`the test has no ${path}`)
		return parsed[path]
	}
}

const refuses = (tag: string, read: ReadManifest, reason: string, workflow?: string) =>
	assert.throws(() => releaseOf(tag, read, workflow), { message: reason }, tag)

describe('a release tag', () => {
	test('releases the package of its prefix at the version of that package\'s manifest', () => {
		const released: [string, Release][] = [
			['v2.1.0', { directory: 'js', name: '@limaformat/lima', title: 'Lima for TypeScript', latest: true, version: '2.1.0', prerelease: false }],
			['lsp/v2.1.0-rc.1', { directory: 'editors/lsp', name: '@limaformat/lima-language-server', title: 'Lima language server', latest: false, version: '2.1.0-rc.1', prerelease: true }],
			['cli/v2.1.0', { directory: 'cli', name: '@limaformat/cli', title: 'Lima command-line checker', latest: false, version: '2.1.0', prerelease: false }],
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
		refuses('cli/v2.1.1', manifests(), 'the tag cli/v2.1.1 is not cli/v2.1.0, the version of cli/package.json')
		// The version of the Lima package is not that of the checker, which has a manifest of its own.
		refuses('cli/v2.1.0', manifests({ 'cli/package.json': { name: '@limaformat/cli', version: '2.1.1' } }),
			'the tag cli/v2.1.0 is not cli/v2.1.1, the version of cli/package.json')
		refuses('python/v2.1.0', manifests(), 'the tag python/v2.1.0 is not python/v2.1.0rc1, the version of python/pyproject.toml')
		refuses('rust/v2.1.00', manifests(), 'the tag rust/v2.1.00 is not rust/v2.1.0, the version of rust/Cargo.toml')
	})

	test('releases a Go module only under the path of its major version', () => {
		const withSuffix = 'go/go.mod names the module github.com/limaformat/lima/go/v2, but the tag '
		refuses('go/v3.0.0', manifests(), `${withSuffix}go/v3.0.0 releases github.com/limaformat/lima/go/v3`)
		refuses('go/v1.9.0', manifests(), `${withSuffix}go/v1.9.0 releases github.com/limaformat/lima/go`)
		refuses('go/v0.9.0', manifests(), `${withSuffix}go/v0.9.0 releases github.com/limaformat/lima/go`)
		assert.strictEqual(releaseOf('go/v2.0.0-rc.1', manifests({ 'go/CHANGELOG.md': changelog('2.0.0-rc.1') })).prerelease, true)

		// Before major version 2 a module path has no suffix.
		const unsuffixed = (version: string) =>
			manifests({ 'go/go.mod': goMod('github.com/limaformat/lima/go'), 'go/CHANGELOG.md': changelog(version) })
		for (const version of ['0.9.0', '1.0.0']) assert.strictEqual(releaseOf(`go/v${version}`, unsuffixed(version)).name, 'github.com/limaformat/lima/go')
		refuses('go/v2.0.0', unsuffixed('2.0.0'),
			'go/go.mod names the module github.com/limaformat/lima/go, but the tag go/v2.0.0 releases github.com/limaformat/lima/go/v2')

		// The suffix of the tag's major version does not make another module Lima's, which the facts refuse too.
		for (const module of ['example.org/other/v2', 'github.com/limaformat/lima/v2', 'github.com/limaformat/lima/go/go/v2']) {
			refuses('go/v2.1.0', manifests({ 'go/go.mod': goMod(module) }),
				`go/go.mod names the module ${module}, but the tag go/v2.1.0 releases github.com/limaformat/lima/go/v2`)
		}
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
			assert.deepStrictEqual(releaseOf(`go/v${version}`, manifests({ 'go/CHANGELOG.md': changelog(version) })), {
				directory: 'go', name: 'github.com/limaformat/lima/go/v2', title: 'Lima for Go', latest: false, version, prerelease: true,
			})
		}
		// Only Go reads a version this way.
		const elsewhere = manifests({
			'js/package.json': { version: `2.0.0-${revision}` }, 'js/CHANGELOG.md': changelog(`2.0.0-${revision}`),
			'rust/Cargo.toml': cargo(`2.0.0-${revision}`), 'rust/CHANGELOG.md': changelog(`2.0.0-${revision}`),
		})
		for (const prefix of ['v', 'rust/v']) assert.strictEqual(releaseOf(`${prefix}2.0.0-${revision}`, elsewhere).prerelease, true)
	})

	test('releases nothing in the workflow file of another registry', () => {
		const tags = ['v2.1.0', 'lsp/v2.1.0-rc.1', 'cli/v2.1.0', 'python/v2.1.0rc1', 'rust/v2.1.0', 'go/v2.3.4']
		const files = ['release.yml', 'release.yml', 'release.yml', 'release-python.yml', 'release-rust.yml', 'release-go.yml']
		assert.deepStrictEqual(PACKAGES.map((released) => released.workflow), files)
		for (const [index, tag] of tags.entries()) {
			for (const file of [...new Set(files), 'ci.yml', '']) {
				if (file === files[index]) assert.deepStrictEqual(releaseOf(tag, manifests(), file), releaseOf(tag, manifests()), tag)
				else refuses(tag, manifests(), `the tag ${tag} is released by ${files[index]}, not by ${file}`, file)
			}
		}
		// A tag of no package is that first, whatever the file.
		refuses('vscode/v2.1.0', manifests(), 'the tag vscode/v2.1.0 is none of v<version>, lsp/v<version>, cli/v<version>, ' +
			'python/v<version>, rust/v<version> and go/v<version>', 'release.yml')
	})

	test('releases nothing under a prefix of no package', () => {
		const none = 'is none of v<version>, lsp/v<version>, cli/v<version>, python/v<version>, rust/v<version> and go/v<version>'
		// The action of the checker has no tag of its own: a workflow uses it at the tag of the checker.
		for (const tag of ['', '2.1.0', 'V2.1.0', 'vscode/v2.1.0', 'docs/v2.1.0', 'python/2.1.0', 'rust/lima/v2.1.0',
			'refs/tags/v2.1.0', 'go/v2.1.0/extra', 'lsp/', '/v2.1.0', 'cli/2.1.0', 'check-v2.1.0', 'actions/check/v2.1.0']) {
			refuses(tag, manifests(), `the tag ${tag} ${none}`)
		}
	})

	test('releases nothing at a version that is not in its canonical form', () => {
		const semantic = 'is not <major>.<minor>.<patch> with an optional -<prerelease>'
		for (const version of ['2.1', '2.1.0.0', '02.1.0', '2.1.0-', '2.1.0-01', '2.1.0-rc..1', '2.1.0+build.5', 'v2.1.0',
			'1234567890123456.0.0', '2.1.0rc1', '']) {
			const npm = manifests({ 'js/package.json': { version } })
			refuses(`v${version}`, npm, `the version ${version} of js/package.json ${semantic}`)
			const rust = manifests({ 'rust/Cargo.toml': cargo(version) })
			refuses(`rust/v${version}`, rust, `the version ${version} of rust/Cargo.toml ${semantic}`)
			refuses(`go/v${version}`, manifests(), `the version ${version} of the tag go/v${version} ${semantic}`)
		}
		for (const version of ['2.1', '02.1.0', '2.1.0-rc.1', '2.1.0rc', '2.1.0rc01', '2.1.0RC1', '2.1.0c1', '2.1.0.post1',
			'2.1.0.dev1', '2.1.0+local', '1!2.1.0']) {
			const python = manifests({ 'python/pyproject.toml': pyproject({ version }) })
			refuses(`python/v${version}`, python,
				`the version ${version} of python/pyproject.toml is not <major>.<minor>.<patch> with an optional a<n>, b<n> or rc<n>`)
		}
		for (const [version, prerelease] of [['2.1.0', false], ['2.1.0a1', true], ['2.1.0b12', true], ['0.0.0rc0', true]] as const) {
			const python = manifests({ 'python/pyproject.toml': pyproject({ version }), 'python/CHANGELOG.md': changelog(version) })
			assert.strictEqual(releaseOf(`python/v${version}`, python).prerelease, prerelease, version)
		}
		const longest = '123456789012345.0.0-0.a-b.1x'
		const npm = manifests({ 'js/package.json': { version: longest }, 'js/CHANGELOG.md': changelog(longest) })
		assert.strictEqual(releaseOf(`v${longest}`, npm).prerelease, true)

		// A version that holds a line break is a string all the same, and the whole of it is none in the form.
		for (const version of ['2.1.0\n', '\n2.1.0', '2.1.0\n2.1.0', '2.1.0\r\n']) {
			refuses('v2.1.0', manifests({ 'js/package.json': { version } }), `the version ${version} of js/package.json ${semantic}`)
			refuses('rust/v2.1.0', manifests({ 'rust/Cargo.toml': cargo(version) }), `the version ${version} of rust/Cargo.toml ${semantic}`)
			refuses('python/v2.1.0', manifests({ 'python/pyproject.toml': pyproject({ version }) }),
				`the version ${version} of python/pyproject.toml is not <major>.<minor>.<patch> with an optional a<n>, b<n> or rc<n>`)
		}
	})

	test('releases nothing from a manifest that states no string as its version, and says what it found there', () => {
		const stated = (path: string, manifest: unknown, tag: string, reason: string) => refuses(tag, manifests({ [path]: manifest }), reason)
		stated('js/package.json', { version: 2 }, 'v2', 'expected a string as version in js/package.json, found 2')
		stated('js/package.json', { version: null }, 'v2.1.0', 'expected a string as version in js/package.json, found null')
		stated('js/package.json', [], 'v2.1.0', 'expected a string as version in js/package.json, found undefined')
		stated('editors/lsp/package.json', { name: '2.1.0' }, 'lsp/v2.1.0', 'expected a string as version in editors/lsp/package.json, found undefined')
		stated('cli/package.json', { name: '@limaformat/cli', version: ['2.1.0'] }, 'cli/v2.1.0', 'expected a string as version in cli/package.json, found ["2.1.0"]')

		const python = (found: string) => `expected a string as project.version in python/pyproject.toml, found ${found}`
		stated('python/pyproject.toml', pyproject({}), 'python/v2.1.0', python('undefined'))
		stated('python/pyproject.toml', pyproject({ version: 2.1 }), 'python/v2.1', python('2.1'))
		stated('python/pyproject.toml', pyproject({ version: ['2.1.0'] }), 'python/v2.1.0', python('["2.1.0"]'))
		// TOML has numbers that JSON has not, and would show as null.
		stated('python/pyproject.toml', pyproject({ version: NaN }), 'python/v2.1.0', python('NaN'))
		stated('python/pyproject.toml', pyproject({ version: [-Infinity, { release: NaN }] }), 'python/v2.1.0', python('[-Infinity,{"release":NaN}]'))
		// The version of another table is not that of the project.
		stated('python/pyproject.toml', { tool: { other: { version: '2.1.0' } } }, 'python/v2.1.0', python('undefined'))
		stated('python/pyproject.toml', { project: 'limaformat', version: '2.1.0' }, 'python/v2.1.0', python('undefined'))

		const rust = (found: string) => `expected a string as package.version in rust/Cargo.toml, found ${found}`
		stated('rust/Cargo.toml', cargo({ workspace: true }), 'rust/v2.1.0', rust('{"workspace":true}'))
		stated('rust/Cargo.toml', cargo(undefined), 'rust/v2.1.0', rust('undefined'))
		stated('rust/Cargo.toml', { workspace: { package: { version: '2.1.0' } } }, 'rust/v2.1.0', rust('undefined'))

		// Go 1.27 prints a go.mod without a module line with an empty path.
		stated('go/go.mod', goMod(''), 'go/v2.1.0', 'expected a module path in go/go.mod, found ""')
		// Go hands on a quoted path with an escaped line break as a path that holds one. No line of it is the path.
		for (const module of ['github.com/limaformat/lima/go/v2\n', '\ngithub.com/limaformat/lima/go/v2', 'github.com/limaformat/lima/go/v2\nother']) {
			stated('go/go.mod', goMod(module), 'go/v2.1.0', `expected a module path in go/go.mod, found ${JSON.stringify(module)}`)
		}
		stated('go/go.mod', { Go: '1.22' }, 'go/v2.1.0', 'expected a module path in go/go.mod, found undefined')
	})

	test('releases nothing from a pyproject.toml that leaves its version to the build backend', () => {
		const dynamic = (project: Record<string, unknown>, found: string) => refuses('python/v2.1.0', manifests({ 'python/pyproject.toml': pyproject(project) }),
			`python/pyproject.toml does not state its version: project.dynamic is ${found}`)
		dynamic({ dynamic: ['version'] }, '["version"]')
		// A build backend refuses a version that is stated and dynamic at once.
		dynamic({ version: '2.1.0', dynamic: ['description', 'version'] }, '["description","version"]')
		dynamic({ version: '2.1.0', dynamic: 'version' }, '"version"')
		const others = manifests({ 'python/pyproject.toml': pyproject({ version: '2.1.0', dynamic: ['description'] }), 'python/CHANGELOG.md': changelog('2.1.0') })
		assert.strictEqual(releaseOf('python/v2.1.0', others).version, '2.1.0')
	})

	test('releases nothing that its changelog does not date as the latest release', () => {
		// The tag of each package at the version of its manifest, and the package's heading of that version before its date.
		const releases = [
			['v2.1.0', 'js/CHANGELOG.md', '2.1.0', '## [2.1.0]'],
			['lsp/v2.1.0-rc.1', 'editors/lsp/CHANGELOG.md', '2.1.0-rc.1', '## 2.1.0-rc.1'],
			['cli/v2.1.0', 'cli/CHANGELOG.md', '2.1.0', '## [2.1.0]'],
			['python/v2.1.0rc1', 'python/CHANGELOG.md', '2.1.0rc1', '## [2.1.0rc1]'],
			['rust/v2.1.0', 'rust/CHANGELOG.md', '2.1.0', '## [2.1.0]'],
			['go/v2.3.4', 'go/CHANGELOG.md', '2.3.4', '## [2.3.4]'],
		] as const
		assert.deepStrictEqual(releases.map(([tag]) => tag.slice(0, tag.lastIndexOf('v') + 1)), PACKAGES.map((released) => released.prefix))
		for (const [tag, path, version, heading] of releases) {
			/** Refuses the tag where its changelog is this text, and says what the changelog has as its latest release. */
			const latest = (text: string, found: string) => refuses(tag, manifests({ [path]: text }),
				`expected ${heading} — <YYYY-MM-DD> as the latest release in ${path}, found ${found}`)
			const unreleased = heading.replace(version, 'Unreleased')
			const earlier = `${heading.replace(version, '2.0.0')} — 2026-12-08`
			// The release is still to come: its entries are under Unreleased, and the earlier releases are dated.
			latest(`# Changelog\n\n${unreleased}\n\n### Added\n\n- A feature.\n\n${earlier}\n`, JSON.stringify(earlier))
			latest(`# Changelog\n\n${unreleased}\n\n- A feature.\n`, 'no heading of a release')
			latest('', 'no heading of a release')
			// The heading of the version has no date, something else in its place, or more after it.
			for (const line of [heading, `${heading} — `, `${heading} — <YYYY-MM-DD>`, `${heading} — 2026-12`, `${heading} — 2026-12-090`,
				`${heading} - 2026-12-09`, `${heading} 2026-12-09`, `${heading} — 2026-12-09 [YANKED]`, `${heading} — 2026-12-09 `]) {
				latest(`# Changelog\n\n${unreleased}\n\n${line}\n\n${earlier}\n`, JSON.stringify(line))
			}
			// A dated heading of another version that begins with this one is none of this one.
			for (const other of [`${version}1`, `${version}.1`, `${version}-rc.1`]) {
				const line = `${heading.replace(version, other)} — 2026-12-09`
				latest(`${line}\n`, JSON.stringify(line))
			}
			// A heading with only one of the package's brackets names no version.
			if (heading.includes('[')) {
				for (const line of [heading.replace('[', 'x'), heading.replace(']', 'x')]) {
					latest(`${line} — 2026-12-09\n`, JSON.stringify(`${line} — 2026-12-09`))
				}
			}
			// A line that is no level-2 heading names no release, though it dates this version: a heading of another
			// level, an indented one, a quoted one, and text.
			for (const line of [`#${heading}`, heading.slice(1), ` ${heading}`, `> ${heading}`, `See ${heading}`]) {
				latest(`# Changelog\n\n${unreleased}\n\n${line} — 2026-12-09\n\n${earlier}\n`, JSON.stringify(earlier))
			}
			// The first release is the latest one: a newer one above this version, undated or dated. So a tag of an older
			// release than the newest one, a backport, releases nothing.
			const newer = heading.replace(version, '9.0.0')
			latest(`# Changelog\n\n${unreleased}\n\n${newer}\n\n${heading} — 2026-12-09\n`, JSON.stringify(newer))
			latest(`# Changelog\n\n${newer} — 2026-12-14\n\n${heading} — 2026-12-09\n`, JSON.stringify(`${newer} — 2026-12-14`))
			// Nothing below the latest release counts, neither a heading in a fence nor one in a comment.
			latest(`# Changelog\n\n${earlier}\n\n\`\`\`markdown\n${heading} — 2026-12-09\n\`\`\`\n`, JSON.stringify(earlier))
			latest(`# Changelog\n\n${earlier}\n\n<!--\n${heading} — 2026-12-09\n-->\n`, JSON.stringify(earlier))
		}
		// A release candidate is not the release that it comes before.
		refuses('lsp/v2.1.0-rc.1', manifests({ 'editors/lsp/CHANGELOG.md': '## 2.1.0 — 2026-12-09\n' }),
			'expected ## 2.1.0-rc.1 — <YYYY-MM-DD> as the latest release in editors/lsp/CHANGELOG.md, found "## 2.1.0 — 2026-12-09"')
		refuses('python/v2.1.0rc1', manifests({ 'python/CHANGELOG.md': changelog('2.1.0') }),
			'expected ## [2.1.0rc1] — <YYYY-MM-DD> as the latest release in python/CHANGELOG.md, found "## [2.1.0] — 2026-12-09"')
		// Each changelog has a form of its own: the language server's has no brackets, and the others have them.
		refuses('lsp/v2.1.0-rc.1', manifests({ 'editors/lsp/CHANGELOG.md': '## [2.1.0-rc.1] — 2026-12-09\n' }),
			'expected ## 2.1.0-rc.1 — <YYYY-MM-DD> as the latest release in editors/lsp/CHANGELOG.md, found "## [2.1.0-rc.1] — 2026-12-09"')
		refuses('v2.1.0', manifests({ 'js/CHANGELOG.md': '## 2.1.0 — 2026-12-09\n' }),
			'expected ## [2.1.0] — <YYYY-MM-DD> as the latest release in js/CHANGELOG.md, found "## 2.1.0 — 2026-12-09"')
		// A changelog that cannot be read stops the release with the same expectation, and so does what a reader gives in
		// place of its text.
		const unread: ReadManifest = (path) => {
			if (path === 'js/CHANGELOG.md') throw new Error('could not read js/CHANGELOG.md: it is not there')
			return manifests()(path)
		}
		refuses('v2.1.0', unread,
			'expected ## [2.1.0] — <YYYY-MM-DD> as the latest release in js/CHANGELOG.md, but could not read js/CHANGELOG.md: it is not there')
		refuses('v2.1.0', manifests({ 'js/CHANGELOG.md': undefined }),
			'expected ## [2.1.0] — <YYYY-MM-DD> as the latest release in js/CHANGELOG.md, found undefined')
	})

	test('releases the version that its changelog dates as the latest release', () => {
		const dated = '## [2.1.0] — 2026-12-09'
		const texts = [
			dated,
			// Below Unreleased, its entries and headings of other levels, and above the earlier releases.
			`# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A feature.\n\n${dated}\n\n### Fixed\n\n- A fault.\n\n## [2.0.0] — 2026-12-08\n`,
			// Above a heading in a fence and one in a comment, which do not count.
			`${dated}\n\n\`\`\`markdown\n## [9.0.0]\n\`\`\`\n\n<!--\n## [9.0.0] — 2026-12-14\n-->\n`,
			// Lines that end in CR LF.
			`# Changelog\r\n\r\n## [Unreleased]\r\n\r\n${dated}\r\n\r\nA release.\r\n`,
		]
		for (const text of texts) assert.strictEqual(releaseOf('v2.1.0', manifests({ 'js/CHANGELOG.md': text })).version, '2.1.0', text)
	})

	test('reads the manifest and the changelog of its own package alone, so that only a tag of the Go module needs Go', () => {
		const read: string[] = []
		for (const tag of ['v2.1.0', 'lsp/v2.1.0-rc.1', 'cli/v2.1.0', 'python/v2.1.0rc1', 'rust/v2.1.0', 'go/v2.3.4']) {
			releaseOf(tag, (path) => {
				read.push(path)
				return manifests()(path)
			})
		}
		assert.deepStrictEqual(read, ['js/package.json', 'js/CHANGELOG.md', 'editors/lsp/package.json', 'editors/lsp/CHANGELOG.md',
			'cli/package.json', 'cli/CHANGELOG.md', 'python/pyproject.toml', 'python/CHANGELOG.md', 'rust/Cargo.toml', 'rust/CHANGELOG.md',
			'go/go.mod', 'go/CHANGELOG.md'])
	})
})

/** What a script prints under Bun, whichever runtime runs this test: only Bun has the TOML parser of the script. */
const bun = (script: string): string => {
	const result = spawnSync('bun', ['-e', script], { encoding: 'utf8', timeout: 60_000 })
	if (result.error) throw result.error
	if (result.status !== 0) throw new Error(result.stderr)
	return result.stdout
}

const reader = new URL('../../scripts/facts-sources.ts', import.meta.url)

/**
 * The manifests of the repository at a root as the script reads them: Bun parses each, and Go reads go.mod. An error
 * of the reader is thrown here with its own message, and not with all that Bun prints of an error nobody caught,
 * which holds the paths of this checkout.
 */
const manifestsIn = (root: string): ReadManifest => (path) => {
	const read: { manifest?: unknown; refusal?: string } = JSON.parse(bun(`
		const { readManifest } = await import(${JSON.stringify(reader.href)});
		try {
			console.log(JSON.stringify({ manifest: readManifest(${JSON.stringify(root)}, ${JSON.stringify(path)}) }));
		} catch (error) {
			console.log(JSON.stringify({ refusal: error.message }));
		}
	`))
	if (read.refusal !== undefined) throw new Error(read.refusal)
	return read.manifest
}

/** What a use makes of a repository of its own, which has these files by their paths and is gone afterwards. */
const inRepository = <Result>(files: Record<string, string>, use: (root: string) => Result): Result => {
	const root = mkdtempSync(join(tmpdir(), 'lima-release-tag-'))
	try {
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true })
			writeFileSync(join(root, path), text)
		}
		return use(root)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}

/** What a release-tag.ts says under Bun, which the version job of a release runs it with. */
const runScript = (script: string, ...values: string[]) => {
	const result = spawnSync('bun', [script, ...values], { encoding: 'utf8', timeout: 60_000 })
	if (result.error) throw result.error
	return { status: result.status, stdout: result.stdout.split(/\r?\n/), stderr: result.stderr.trim() }
}

/**
 * What the script says of a tag in a repository of its own, which has these files and a copy of the scripts: the
 * script reads the repository that it lies in. This is the program a release runs, not the rules and the reader as a
 * test puts them together, and it reads files that this repository does not have.
 */
const scriptIn = (tag: string, files: Record<string, string>) => inRepository(files, (copy) => {
	cpSync(join(root, 'scripts'), join(copy, 'scripts'), { recursive: true })
	return runScript(join(copy, 'scripts/release-tag.ts'), tag)
})
/** The changelog of a tag's package that dates the tag's version as its latest release, as Keep a Changelog writes it. */
const datedFor = (tag: string): Record<string, string> => {
	const released = PACKAGES.find((candidate) => tag.startsWith(candidate.prefix))!
	return { [`${released.directory}/CHANGELOG.md`]: changelog(tag.slice(released.prefix.length)) }
}
/** What the script says of a tag where one manifest lies beside a changelog that dates the tag's version. */
const scriptWith = (tag: string, path: string, text: string) => scriptIn(tag, { ...datedFor(tag), [path]: text })
const refusal = (reason: string) => ({ status: 1, stdout: [''], stderr: reason })

// The script has Go read go.mod. A checkout without Go skips the tests that read one, as the gate says. CI and a
// release require Go.
const goVersion = spawnSync('go', ['version'], { timeout: 60_000 })
const withoutGo = (goVersion.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? 'Go is not installed' : false

describe('a release tag of files, read as the script reads them', () => {
	/** What the tag releases in a repository of its own, which has this one manifest beside a changelog that dates it. */
	const releaseWith = (tag: string, path: string, text: string): Release =>
		inRepository({ ...datedFor(tag), [path]: text }, (root) => releaseOf(tag, manifestsIn(root)))
	const python = (tag: string, text: string): Release => releaseWith(tag, 'python/pyproject.toml', text)
	const rust = (tag: string, text: string): Release => releaseWith(tag, 'rust/Cargo.toml', text)
	const go = (tag: string, text: string): Release => releaseWith(tag, 'go/go.mod', text)

	const pyprojectToml = (project: string): string =>
		`[build-system]\nrequires = ["flit_core>=3.12,<4"]\n\n[project]\nname = "limaformat"\n${project}\n\n[tool.other]\nversion = "9.9.9"\n`
	const cargoToml = (version: string): string =>
		`[package]\nname = "lima"\n${version}\nedition = "2021"\n\n[dev-dependencies]\nserde_json = { version = "1" }\n`
	const crlf = (text: string): string => text.replaceAll('\n', '\r\n')

	test('has the version of a manifest however TOML writes it', () => {
		const written = ['version = "2.1.0"', 'version   =   "2.1.0"   # the release', "version = '2.1.0'", '"version" = "2.1.0"',
			'  version = "2.1.0"', 'version = "2.1\\u002E0"']
		for (const version of written) {
			assert.strictEqual(python('python/v2.1.0', pyprojectToml(version)).version, '2.1.0', version)
			assert.strictEqual(python('python/v2.1.0', crlf(pyprojectToml(version))).version, '2.1.0', version)
			assert.strictEqual(rust('rust/v2.1.0', cargoToml(version)).version, '2.1.0', version)
			assert.strictEqual(rust('rust/v2.1.0', crlf(cargoToml(version))).version, '2.1.0', version)
		}
		// A table has other spellings than a header on a line of its own.
		assert.strictEqual(python('python/v2.1.0', 'project.version = "2.1.0"\n').version, '2.1.0')
		assert.strictEqual(python('python/v2.1.0', 'project = { name = "limaformat", version = "2.1.0" }\n').version, '2.1.0')
		assert.strictEqual(rust('rust/v2.1.0', '[package] # the crate\nversion = "2.1.0"\n').version, '2.1.0')
	})

	test('has no version from the text of a multi-line string', () => {
		const readme = 'readme.content-type = "text/markdown"\nreadme.text = """\n[project]\nversion = "2.9.9"\n"""'
		const stated = pyprojectToml(`version = "2.1.0"\n${readme}`)
		assert.strictEqual(python('python/v2.1.0', stated).version, '2.1.0')
		assert.throws(() => python('python/v2.9.9', stated), { message: 'the tag python/v2.9.9 is not python/v2.1.0, the version of python/pyproject.toml' })
		// The package has no version 2.9.9 either where the build backend supplies its version, or where none is stated.
		assert.throws(() => python('python/v2.9.9', pyprojectToml(`dynamic = ["version"]\n${readme}`)),
			{ message: 'python/pyproject.toml does not state its version: project.dynamic is ["version"]' })
		assert.throws(() => python('python/v2.9.9', pyprojectToml(readme)),
			{ message: 'expected a string as project.version in python/pyproject.toml, found undefined' })
		assert.throws(() => rust('rust/v2.9.9', cargoToml('version.workspace = true\ndescription = """\nversion = "2.9.9"\n"""')),
			{ message: 'expected a string as package.version in rust/Cargo.toml, found {"workspace":true}' })
	})

	test('has no version from a string that holds a line break', () => {
		// The whole string is the version that the manifest states, and it is in no form of a version.
		const refused = 'the version 2.1.0\n of python/pyproject.toml is not <major>.<minor>.<patch> with an optional a<n>, b<n> or rc<n>'
		for (const version of ['version = "2.1.0\\n"', 'version = """\n2.1.0\n"""', "version = '''2.1.0\n'''"]) {
			assert.throws(() => python('python/v2.1.0', pyprojectToml(version)), { message: refused }, version)
		}
		assert.throws(() => rust('rust/v2.1.0', cargoToml('version = "2.1.0\\n"')),
			{ message: 'the version 2.1.0\n of rust/Cargo.toml is not <major>.<minor>.<patch> with an optional -<prerelease>' })
	})

	test('is no release to the script itself where a multi-line string holds the only version', () => {
		const readme = 'readme.content-type = "text/markdown"\nreadme.text = """\n[project]\nversion = "2.9.9"\n"""'
		assert.deepStrictEqual(scriptWith('python/v2.9.9', 'python/pyproject.toml', pyprojectToml(`dynamic = ["version"]\n${readme}`)),
			refusal('python/pyproject.toml does not state its version: project.dynamic is ["version"]'))
		// The script reads this file: it releases the version that the table states.
		assert.deepStrictEqual(scriptWith('python/v2.1.0', 'python/pyproject.toml', pyprojectToml(`version = "2.1.0"\n${readme}`)), {
			status: 0,
			stdout: ['directory=python', 'name=limaformat', 'title=Lima for Python', 'latest=false', 'version=2.1.0', 'prerelease=false', ''],
			stderr: '',
		})
	})

	test('is refused by the script itself with what the manifest states in place of a version, by its type', () => {
		// What TOML has and JSON has not: JSON would show a number that is none as null, and a date as a string.
		const found = [
			['nan', 'NaN'],
			['-inf', '-Infinity'],
			['2026-12-09', 'Temporal.PlainDate 2026-12-09'],
			['2026-12-09T09:11:12Z', 'Temporal.Instant 2026-12-09T09:11:12Z'],
			['[2.1, "0", 2026-12-09]', '[2.1,"0",Temporal.PlainDate 2026-12-09]'],
			['{ workspace = 2026-12-09 }', '{"workspace":Temporal.PlainDate 2026-12-09}'],
		] as const
		for (const [value, shown] of found) {
			assert.deepStrictEqual(scriptWith('python/v2.1.0', 'python/pyproject.toml', pyprojectToml(`version = ${value}`)),
				refusal(`expected a string as project.version in python/pyproject.toml, found ${shown}`), value)
		}
		assert.deepStrictEqual(scriptWith('python/v2.1.0', 'python/pyproject.toml', pyprojectToml('version = "2.1.0"\ndynamic = 2026-12-09')),
			refusal('python/pyproject.toml does not state its version: project.dynamic is Temporal.PlainDate 2026-12-09'))
		// A date is no table: it states nothing under a key.
		assert.deepStrictEqual(scriptWith('rust/v2.1.0', 'rust/Cargo.toml', 'package = 2026-12-09\n'),
			refusal('expected a string as package.version in rust/Cargo.toml, found undefined'))
	})

	test('releases nothing from a manifest that its parser does not read, and gives the parser\'s message', () => {
		const invalid = [
			['python/v2.1.0', 'python/pyproject.toml', 'Bun.TOML.parse', pyprojectToml('version = "2.1.0"\nversion = "2.1.1"')],
			['rust/v2.1.0', 'rust/Cargo.toml', 'Bun.TOML.parse', '[package\nversion = "2.1.0"\n'],
			['v2.1.0', 'js/package.json', 'JSON.parse', '{ "version": "2.1.0", }\n'],
			['lsp/v2.1.0', 'editors/lsp/package.json', 'JSON.parse', 'version: 2.1.0'],
		] as const
		for (const [tag, path, parse, text] of invalid) {
			const message = bun(`try { ${parse}(${JSON.stringify(text)}) } catch (error) { console.log(error.message) }`).trim()
			assert.notStrictEqual(message, '', path)
			assert.throws(() => releaseWith(tag, path, text), { message: `could not read ${path}: ${message}` }, path)
		}
		// Nor is a manifest read that is not there.
		assert.throws(() => releaseWith('v2.1.0', 'editors/lsp/package.json', '{ "version": "2.1.0" }'), /could not read js\/package\.json: \S/)
	})

	test('reads no file as a manifest that has no parser by its name', () => {
		// Cargo.lock is TOML too, and no manifest: a file is read by the parser of its name, not by one that could.
		assert.throws(() => inRepository({ 'rust/Cargo.lock': 'version = 4\n' }, (root) => manifestsIn(root)('rust/Cargo.lock')),
			{ message: 'no parser reads rust/Cargo.lock' })
	})

	test('has the module path that Go reads from go.mod', { skip: withoutGo }, () => {
		const module = 'github.com/limaformat/lima/go/v2'
		const written = [`module ${module}\n\ngo 1.22\n`, `module "${module}"\n\ngo 1.22\n`, `module ${module} // the path\r\n\r\ngo 1.22\r\n`]
		for (const text of written) assert.strictEqual(go('go/v2.3.4', text).name, module, text)
		assert.strictEqual(go('go/v1.0.0', 'module github.com/limaformat/lima/go\n').name, 'github.com/limaformat/lima/go')
		// Go reads a comment from // on, also inside a path.
		assert.throws(() => go('go/v2.3.4', 'module github.com/limaformat/lima//go/v2\n'),
			{ message: 'go/go.mod names the module github.com/limaformat/lima, but the tag go/v2.3.4 releases github.com/limaformat/lima/go/v2' })
		// Go reads an escape in a quoted path, so a path can hold a line break. It is no module path.
		assert.throws(() => go('go/v2.3.4', `module "${module}\\n"\n\ngo 1.22\n`),
			{ message: `expected a module path in go/go.mod, found "${module}\\n"` })
		// A go.mod without a module line names none, however Go prints that.
		assert.throws(() => go('go/v2.3.4', 'go 1.22\n'), { message: /^expected a module path in go\/go\.mod, found / })
		// What Go does not read as a go.mod stops the release, with Go's message of the line.
		assert.throws(() => go('go/v2.3.4', 'module a/v2\nmodule b/v2\n'), /could not read go\/go\.mod: [\s\S]*go\.mod:2: \S/)
	})

	test('is a release to the script itself where go.mod quotes the module path', { skip: withoutGo }, () => {
		assert.deepStrictEqual(scriptWith('go/v2.3.4', 'go/go.mod', 'module "github.com/limaformat/lima/go/v2"\n\ngo 1.22\n'), {
			status: 0,
			stdout: ['directory=go', 'name=github.com/limaformat/lima/go/v2', 'title=Lima for Go', 'latest=false', 'version=2.3.4', 'prerelease=false', ''],
			stderr: '',
		})
		assert.deepStrictEqual(scriptWith('go/v2.3.4', 'go/go.mod', 'module "example.org/other/v2"\n\ngo 1.22\n'),
			refusal('go/go.mod names the module example.org/other/v2, but the tag go/v2.3.4 releases github.com/limaformat/lima/go/v2'))
	})

	/**
	 * What the script itself says of a release whose manifest lies beside a changelog that dates it as the latest
	 * release, one that has the heading of the version without a date, and none: the release, and refusals that name
	 * the expected heading, the first with what the changelog has and the second with why the file was not read.
	 */
	const datedByScript = (tag: string, manifest: string, text: string, version: string, heading: string) => {
		const path = `${dirname(manifest)}/CHANGELOG.md`
		const expected = `expected ${heading} — <YYYY-MM-DD> as the latest release in ${path}`
		const dated = scriptIn(tag, { [manifest]: text, [path]: crlf(`# Changelog\n\n${heading} — 2026-12-09\n\nA release.\n`) })
		assert.deepStrictEqual({ status: dated.status, stderr: dated.stderr }, { status: 0, stderr: '' }, tag)
		assert.ok(dated.stdout.includes(`version=${version}`), tag)
		assert.deepStrictEqual(scriptIn(tag, { [manifest]: text, [path]: `# Changelog\n\n${heading}\n\nA release to come.\n` }),
			refusal(`${expected}, found ${JSON.stringify(heading)}`), tag)
		const missing = scriptIn(tag, { [manifest]: text })
		const unread = `${expected}, but could not read ${path}: `
		assert.deepStrictEqual({ ...missing, stderr: missing.stderr.slice(0, unread.length) }, refusal(unread), tag)
		assert.ok(missing.stderr.length > unread.length, missing.stderr)
	}

	test('is refused by the script itself where the changelog of the package does not date the release', () => {
		const json = '{ "version": "2.1.0" }\n'
		datedByScript('v2.1.0', 'js/package.json', json, '2.1.0', '## [2.1.0]')
		datedByScript('lsp/v2.1.0', 'editors/lsp/package.json', json, '2.1.0', '## 2.1.0')
		datedByScript('cli/v2.1.0', 'cli/package.json', json, '2.1.0', '## [2.1.0]')
		datedByScript('python/v2.1.0', 'python/pyproject.toml', pyprojectToml('version = "2.1.0"'), '2.1.0', '## [2.1.0]')
		datedByScript('rust/v2.1.0', 'rust/Cargo.toml', cargoToml('version = "2.1.0"'), '2.1.0', '## [2.1.0]')
	})

	test('is refused by the script itself where the changelog of the Go module does not date the release', { skip: withoutGo }, () => {
		datedByScript('go/v2.3.4', 'go/go.mod', 'module github.com/limaformat/lima/go/v2\n\ngo 1.22\n', '2.3.4', '## [2.3.4]')
	})
})

describe('this repository', { skip: withoutGo }, () => {
	// Each tag from a reading of its own, which shares no code with the script: the parser of a format reads the file
	// here, and the test takes the key. Bun parses TOML in a process of its own, whichever runtime runs this test, and
	// Go prints go.mod with the toolchain at hand and without a workspace, as the script has it do.
	const json = (path: string) => JSON.parse(repository(path))
	const toml = (path: string) => JSON.parse(bun(`console.log(JSON.stringify(Bun.TOML.parse(await Bun.file(${JSON.stringify(join(root, path))}).text())))`))
	const goMod = (path: string) => {
		const result = spawnSync('go', ['mod', 'edit', '-json', join(root, path)],
			{ encoding: 'utf8', timeout: 60_000, env: { ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off' } })
		if (result.error) throw result.error
		if (result.status !== 0) throw new Error(result.stderr)
		return JSON.parse(result.stdout)
	}
	const string = (value: unknown, stated: string): string => {
		assert.strictEqual(typeof value, 'string', `${stated} is no string`)
		return value as string
	}
	const goModule = string(goMod('go/go.mod').Module?.Path, 'the module path of go/go.mod')
	const goMajor = /^github\.com\/limaformat\/lima\/go\/v([0-9]+)$/.exec(goModule)?.[1]
	assert.ok(goMajor, `go/go.mod names the module ${goModule}`)
	// Go states no version, and a checkout need not have the tags of the repository: the Go module's latest release is
	// the first one that its changelog dates, the version that the facts state for Go.
	const goReleased = /^## \[([^\]\n]+)\] — [0-9]{4}-[0-9]{2}-[0-9]{2}$/m.exec(repository('go/CHANGELOG.md'))?.[1]
	assert.ok(goReleased, 'go/CHANGELOG.md dates a release')
	const tags = [
		`v${string(json('js/package.json').version, 'version of js/package.json')}`,
		`lsp/v${string(json('editors/lsp/package.json').version, 'version of editors/lsp/package.json')}`,
		`cli/v${string(json('cli/package.json').version, 'version of cli/package.json')}`,
		`python/v${string(toml('python/pyproject.toml').project?.version, 'project.version of python/pyproject.toml')}`,
		`rust/v${string(toml('rust/Cargo.toml').package?.version, 'package.version of rust/Cargo.toml')}`,
		`go/v${goReleased}`,
	]
	const read = manifestsIn(root)

	test('states every version where the script reads it and dates it in its changelog, so the tag of each manifest as it stands is a release', () => {
		assert.deepStrictEqual(tags.map((tag) => releaseOf(tag, read).directory), PACKAGES.map((released) => released.directory))
		refuses(`go/v${Number(goMajor) + 1}.0.0`, read,
			`go/go.mod names the module github.com/limaformat/lima/go/v${goMajor}, but the tag go/v${Number(goMajor) + 1}.0.0 ` +
			`releases github.com/limaformat/lima/go/v${Number(goMajor) + 1}`)
	})

	// The script reads the manifests under Bun, which the version job of a release runs it with.
	const script = join(root, 'scripts/release-tag.ts')
	const run = (...values: string[]) => runScript(script, ...values)

	test('gets the outputs of a version job from the script, and a refusal as a failed step', () => {
		for (const [index, tag] of tags.entries()) {
			const released = { status: 0, stdout: [...outputLines(releaseOf(tag, read)), ''], stderr: '' }
			assert.deepStrictEqual(run(tag), released, tag)
			assert.deepStrictEqual(run(tag, PACKAGES[index]!.workflow), released, tag)
		}
		assert.deepStrictEqual(run('vscode/v2.1.0'), {
			status: 1,
			stdout: [''],
			stderr: 'the tag vscode/v2.1.0 is none of v<version>, lsp/v<version>, cli/v<version>, python/v<version>, rust/v<version> and go/v<version>',
		})
		assert.deepStrictEqual(run(tags[0]!, 'release-python.yml'), {
			status: 1, stdout: [''], stderr: `the tag ${tags[0]} is released by release.yml, not by release-python.yml`,
		})
		assert.deepStrictEqual(run(`go/v${goMajor}.0.0-20261208000000-deadbeef0000`, 'release-go.yml').status, 1)
		assert.deepStrictEqual(run(`${tags[0]}-other`).status, 1)
		// The checker has a manifest of its own: its tag at another version than cli/package.json states releases nothing.
		const checker = tags[PACKAGES.findIndex((released) => released.directory === 'cli')]!
		assert.deepStrictEqual(run(`${checker}-other`, 'release.yml'),
			refusal(`the tag ${checker}-other is not ${checker}, the version of cli/package.json`))
		for (const wrong of [[], ['v2.1.0', 'release.yml', 'lsp/v2.1.0']]) {
			assert.deepStrictEqual(run(...wrong), { status: 2, stdout: [''], stderr: 'usage: bun scripts/release-tag.ts <tag> [<workflow file>]' })
		}
	})
})

interface Step {
	'timeout-minutes'?: number
	id?: string
	name?: string
	uses?: string
	run?: string
	if?: string
	with?: Record<string, unknown>
	env?: Record<string, string>
}

interface Job {
	'timeout-minutes'?: number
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
		assert.deepStrictEqual(readdirSync(join(root, '.github/workflows')).sort(), ['ci.yml', 'differential.yml', ...files].sort())
		for (const file of ['ci.yml', 'differential.yml'])
			assert.doesNotMatch(text(file).replace(/^\s*#.*$/gm, ''), /environment|id-token|contents: write/)
	})

	test('the reader differential runs weekly and on dispatch with read access', () => {
		const workflow = load(text('differential.yml')) as Workflow
		assert.deepStrictEqual(workflow.on, { schedule: [{ cron: '17 3 * * 1' }], workflow_dispatch: null })
		assert.deepStrictEqual(workflow.permissions, { contents: 'read' })
		const job = workflow.jobs.explore, steps = job.steps!
		const seeds = steps.findIndex(step => step.id === 'seeds')
		assert.ok(seeds >= 0 && seeds < steps.findIndex(step => step.run?.startsWith('rustup toolchain install')))
		const readers = steps.filter(step => step.run?.includes('bun src/lima-2/differential.ts --explore'))
		assert.deepEqual(readers.map(step => step.name), ['Rust', 'Go', 'Python'])
		for (const step of readers.slice(1)) assert.equal(step.if, "${{ !cancelled() && steps.seeds.outcome == 'success' }}", step.name)
		assert.ok(readers.every(step => (step['timeout-minutes'] ?? 0) > 0))
		assert.ok(job['timeout-minutes']! >= readers.reduce((sum, step) => sum + step['timeout-minutes']!, 0))
		const upload = steps.find(step => action(step) === 'actions/upload-artifact')
		assert.equal(upload?.if, "${{ always() && hashFiles('records/**/differences.jsonl') != '' }}")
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
		const decimalOnly = /^if \[\[ ! "\$ARTIFACT" =~ \^\[0-9\]\+\$ \]\]; then\n.*\n {2}exit 1\nfi\n$/
		for (const file of withArchives) {
			const jobs = jobsOf(file)
			assert.strictEqual(jobs.build!.outputs!.artifact, '${{ steps.upload.outputs.artifact-id }}', file)
			const uploads = jobs.build!.steps!.filter((step) => action(step) === 'actions/upload-artifact')
			assert.deepStrictEqual(uploads.map((step) => step.id), ['upload'], file)
			// The step after the upload stops the build when the upload gave no ID.
			const checked = jobs.build!.steps!.at(-1)!
			assert.deepStrictEqual(checked.env, { ARTIFACT: '${{ steps.upload.outputs.artifact-id }}' }, file)
			assert.match(checked.run!, decimalOnly, file)

			const downloads = stepsOf(file).filter(([, step]) => action(step) === 'actions/download-artifact')
			sameNames(downloads.map(([name]) => name), ['attest', 'github', registryJob[file]!], file)
			for (const [name, step] of downloads) {
				assert.deepStrictEqual(step.with, { 'artifact-ids': '${{ needs.build.outputs.artifact }}', path: 'package', 'merge-multiple': true }, `${file}: ${name}`)
				assert.ok(needs(jobs[name]!).includes('build'), `${file}: ${name} needs build`)
				const steps = jobs[name]!.steps!
				const at = steps.indexOf(step)
				// The step before the download stops the job when it received no ID: GitHub drops a job output that
				// matches a masked value, and a download without an ID takes every artifact of the run.
				const received = steps[at - 1]!
				assert.deepStrictEqual(received.env, { ARTIFACT: '${{ needs.build.outputs.artifact }}' }, `${file}: ${name}`)
				assert.match(received.run!, decimalOnly, `${file}: ${name}`)
				// Nothing else of the job runs before the archives are downloaded and compared with their checksums.
				assert.match(steps[at + 1]!.run!, /sha256sum --check --strict SHA256SUMS/, `${file}: ${name}`)
				assert.deepStrictEqual(steps.slice(0, at - 1).filter((earlier) => earlier.run !== undefined), [], `${file}: ${name}`)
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

	// The workflows, the actions they share, and the action that a workflow of another repository uses.
	const actionFiles = [
		...readdirSync(join(root, '.github/workflows')).map((name) => `.github/workflows/${name}`),
		...readdirSync(join(root, '.github/actions')).map((name) => `.github/actions/${name}/action.yml`),
		...readdirSync(join(root, 'actions')).map((name) => `actions/${name}/action.yml`),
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
