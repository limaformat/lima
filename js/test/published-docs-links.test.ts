import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `js/README.md` and `js/CHANGELOG.md` both ship inside the npm tarball on
 * their own (package.json's `files` list holds `dist` and the package's own
 * documents and licenses, no `docs/` or `corpus/`), so every link in
 * either must be absolute, not a relative `../docs/...` path that only
 * resolves inside this monorepo checkout.
 *
 * This can't verify the URLs are actually live on GitHub without a network
 * call, but it can verify the *path portion* of every
 * `github.com/limaformat/lima/(blob|tree)/main/<path>` link points at a
 * file that genuinely exists in this checkout — catching the far more
 * likely failure mode: a renamed or deleted doc that a published file
 * forgot to follow.
 */
for (const filename of ['README.md', 'CHANGELOG.md']) {
	describe(`js/${filename} links`, () => {
		const filePath = join(import.meta.dirname, '..', filename)
		const repoRoot = join(import.meta.dirname, '..', '..')
		const contents = readFileSync(filePath, 'utf-8')

		const linkPattern = /https:\/\/github\.com\/limaformat\/lima\/(blob|tree)\/main\/([^#?)\s]+)/g
		const paths = [...contents.matchAll(linkPattern)].map((m) => m[2])

		it('found at least one repository link to check', () => {
			assert.ok(paths.length > 0)
		})

		for (const path of paths) {
			it(`${path} exists in this checkout`, () => {
				assert.strictEqual(existsSync(join(repoRoot, path)), true, path)
			})
		}
	})
}

describe('js/README.md links', () => {
	const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf-8')
	const repoRoot = join(import.meta.dirname, '..', '..')

	it('the bare repository link (#readme) resolves to the root README', () => {
		assert.ok(readme.includes('https://github.com/limaformat/lima#readme'))
		assert.strictEqual(existsSync(join(repoRoot, 'README.md')), true)
	})
})
