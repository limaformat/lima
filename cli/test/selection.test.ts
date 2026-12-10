import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { findingsOf, inTree, lima, native, page } from './run.ts'

// Every file has one finding, so the files of the findings are the files that were checked, in the order of the output.
const flagged = page('v: 1.0')
const checked = (cwd: string, ...paths: string[]) => {
	const run = lima(cwd, 'check', '--format', 'json', ...paths)
	return { status: run.status, stderr: run.stderr, files: findingsOf(run).map(finding => finding.file) }
}

const files = {
	'README.md': flagged,
	'docs/guide.markdown': flagged,
	'docs/UPPER.MD': flagged,
	'docs/nested/deep/page.mdx': flagged,
	'docs/notes.txt': flagged,
	'docs/markdown': flagged,
	'.github/skills/demo/reference.md': flagged,
	'.git/info/exclude.md': flagged,
	'node_modules/package/README.md': flagged,
	'docs/node_modules/package/README.md': flagged,
	'docs/nested/.git/description.md': flagged,
}
const walked = ['.github/skills/demo/reference.md', 'README.md', 'docs/UPPER.MD', 'docs/guide.markdown', 'docs/nested/deep/page.mdx'].map(native)

describe('which files are checked', () => {
	test('a directory is walked for Markdown files, hidden directories too, without .git and node_modules', () => {
		inTree(files, root => {
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: walked })
			assert.deepStrictEqual(checked(root, '.'), { status: 0, stderr: '', files: walked })
			assert.deepStrictEqual(checked(root, 'docs/nested').files, [native('docs/nested/deep/page.mdx')])
		})
	})

	test('an explicit file is checked whatever its extension, and an explicit directory is walked whatever its name', () => {
		inTree(files, root => {
			assert.deepStrictEqual(checked(root, 'docs/notes.txt', 'docs/markdown').files, ['docs/markdown', 'docs/notes.txt'].map(native))
			assert.deepStrictEqual(checked(root, 'node_modules').files, [native('node_modules/package/README.md')])
		})
	})

	test('overlapping arguments check a file once, in the order of the paths and not of the arguments', () => {
		inTree(files, root => {
			const overlapping = checked(root, 'docs/nested', 'docs', '.', join('docs', 'guide.markdown'), './docs/../README.md', join(root, 'docs'))
			assert.deepStrictEqual(overlapping, { status: 0, stderr: '', files: walked })
		})
	})

	test('a path from another working directory is named from there', () => {
		inTree(files, root => {
			assert.deepStrictEqual(checked(join(root, 'docs', 'nested'), '../guide.markdown', 'deep').files,
				['../guide.markdown', 'deep/page.mdx'].map(native))
		})
	})

	test('a path that does not exist is a usage error that says how a directory is read', () => {
		inTree(files, root => {
			for (const missing of ['absent.md', '**/*.md', 'README.md/below']) {
				const run = lima(root, 'check', 'docs', missing)
				assert.strictEqual(run.status, 2, run.stderr)
				assert.strictEqual(run.stdout, '')
				assert.strictEqual(run.stderr, `lima: ${JSON.stringify(missing)} does not exist. A path is a file or a directory, and a directory is ` +
					'walked recursively: no pattern is expanded\nSee lima --help\n')
			}
		})
	})

	// A junction is what Windows lets any user make, and elsewhere it is a symbolic link like another.
	test('a link to a directory is passed by in a walk and refused as an explicit path, also on the way to a file', () => {
		inTree(files, root => {
			symlinkSync(join(root, 'docs', 'nested'), join(root, 'docs', 'linked'), 'junction')
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: walked })
			for (const path of ['docs/linked', 'docs/linked/deep/page.mdx'].map(native)) {
				assert.deepStrictEqual(checked(root, path, 'README.md'), {
					status: 2, stderr: `lima: ${path}: is or passes through a symbolic link, which is not supported\n`, files: ['README.md'],
				})
			}
		})
	})

	const noFileLink = inTree({ 'target.md': '' }, root => {
		try {
			symlinkSync(join(root, 'target.md'), join(root, 'link.md'), 'file')
			return false
		} catch {
			return 'this system does not let the test make a symbolic link to a file'
		}
	})
	test('a link to a file is passed by in a walk and refused as an explicit path', { skip: noFileLink }, () => {
		inTree(files, root => {
			symlinkSync(join(root, 'README.md'), join(root, 'docs', 'linked.md'), 'file')
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: walked })
			assert.deepStrictEqual(checked(root, native('docs/linked.md'), 'README.md'), {
				status: 2, stderr: `lima: ${native('docs/linked.md')}: is or passes through a symbolic link, which is not supported\n`, files: ['README.md'],
			})
		})
	})
})
