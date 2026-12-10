import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, parse, relative, sep } from 'node:path'
import { findingsOf, inTree, lima, namesNothing, native, page, refusedLink } from './run.ts'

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

const noFileLink = refusedLink('file')
const noDirectoryLink = refusedLink('junction')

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
			const overlapping = checked(root, 'docs/nested', 'docs', '.', join('docs', 'guide.markdown'), './docs/../README.md', join(root, 'docs'), `docs${sep}`)
			assert.deepStrictEqual(overlapping, { status: 0, stderr: '', files: walked })
		})
	})

	test('a path from another working directory is named from there', () => {
		inTree(files, root => {
			assert.deepStrictEqual(checked(join(root, 'docs', 'nested'), '../guide.markdown', 'deep').files,
				['../guide.markdown', 'deep/page.mdx'].map(native))
		})
	})

	test('a path that names nothing is a usage error that says how a directory is read, and all that the run says', () => {
		// The file that is not UTF-8 would make a run incomplete with a message of its own.
		inTree({ ...files, 'docs/broken.md': new Uint8Array([0x80]) }, root => {
			for (const missing of ['absent.md', '**/*.md', 'README.md/below', 'README.md/', `README.md${sep}`]) {
				const run = lima(root, 'check', 'docs', missing, 'README.md')
				assert.deepStrictEqual(run, { status: 2, stdout: '', stderr: namesNothing(missing) })
			}
		})
	})

	// The command hands a path to the system as it was typed. What the system makes of `..` after a name that is no
	// directory, this test asks it too: POSIX finds nothing there, and Windows reads the path by its spelling.
	test('a path with .. after a name that does not exist is what the system finds there', () => {
		inTree(files, root => {
			const typed = ['absent', '..', 'README.md'].join(sep)
			const run = lima(root, 'check', '--format', 'json', typed)
			if (existsSync(`${root}${sep}${typed}`)) assert.deepStrictEqual(findingsOf(run).map(finding => finding.file), ['README.md'])
			else assert.deepStrictEqual(run, { status: 2, stdout: '', stderr: namesNothing(typed) })
		})
	})
})

describe('links', () => {
	test('a link to a directory is passed by in a walk, and walked as a path of the command line', { skip: noDirectoryLink }, () => {
		inTree(files, root => {
			symlinkSync(join(root, 'docs', 'nested'), join(root, 'docs', 'linked'), 'junction')
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: walked })
			// The file is named by the path that led to it.
			const below = native('docs/linked/deep/page.mdx')
			assert.deepStrictEqual(checked(root, native('docs/linked')), { status: 0, stderr: '', files: [below] })
			assert.deepStrictEqual(checked(root, `${native('docs/linked')}${sep}`), { status: 0, stderr: '', files: [below] })
			assert.deepStrictEqual(checked(root, below), { status: 0, stderr: '', files: [below] })
		})
	})

	test('a link to a file is passed by in a walk, and checked as a path of the command line', { skip: noFileLink }, () => {
		inTree(files, root => {
			symlinkSync(join(root, 'README.md'), join(root, 'docs', 'linked.md'), 'file')
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: walked })
			assert.deepStrictEqual(checked(root, native('docs/linked.md')), { status: 0, stderr: '', files: [native('docs/linked.md')] })
		})
	})

	test('a link to a file and the file are one file, under the first of the two names', { skip: noFileLink }, () => {
		inTree(files, root => {
			symlinkSync(join(root, 'README.md'), join(root, 'docs', 'linked.md'), 'file')
			symlinkSync(join(root, 'docs', 'guide.markdown'), join(root, 'a-link.md'), 'file')
			for (const paths of [['README.md', native('docs/linked.md')], [native('docs/linked.md'), 'README.md']])
				assert.deepStrictEqual(checked(root, ...paths), { status: 0, stderr: '', files: ['README.md'] })
			assert.deepStrictEqual(checked(root, native('docs/guide.markdown'), 'a-link.md'), { status: 0, stderr: '', files: ['a-link.md'] })
			// The walk passes the links by and reaches each file by its own name.
			assert.deepStrictEqual(checked(root, native('docs/linked.md'), '.'), { status: 0, stderr: '', files: walked })
		})
	})

	test('a link to a directory and the directory are one directory, each file under the first of its names', { skip: noDirectoryLink }, () => {
		inTree(files, root => {
			symlinkSync(join(root, 'docs', 'nested'), join(root, 'docs', 'linked'), 'junction')
			const below = native('docs/linked/deep/page.mdx')
			for (const paths of [['docs/linked', 'docs/nested'], ['docs/nested', 'docs/linked'], ['docs/nested/deep/page.mdx', 'docs/linked']])
				assert.deepStrictEqual(checked(root, ...paths.map(native)), { status: 0, stderr: '', files: [below] })
			assert.deepStrictEqual(checked(root, '.', native('docs/linked')),
				{ status: 0, stderr: '', files: walked.map(path => path === native('docs/nested/deep/page.mdx') ? below : path) })
		})
	})

	// `link` leads to other/dir. The system resolves `link/..` to `other` where it follows the link first, as POSIX
	// does, and to the directory of the link where it reads a path by its spelling, as Windows does. The file that the
	// command checks is the one that the system finds, which this test asks it too, under the name of where it is.
	test('a path with .. after a link to a directory is the file that the system finds there', { skip: noDirectoryLink }, () => {
		inTree({ 'picked.md': page('v: 1.0'), 'other/picked.md': page('w: 2.50'), 'other/dir/page.md': flagged }, root => {
			symlinkSync(join(root, 'other', 'dir'), join(root, 'link'), 'junction')
			const typed = ['link', '..', 'picked.md'].join(sep)
			const found = relative(root, realpathSync.native(`${root}${sep}${typed}`))
			if (sep === '/') assert.strictEqual(found, 'other/picked.md')
			const numbers = new Map([['picked.md', '1.0 reads as the number 1'], [native('other/picked.md'), '2.50 reads as the number 2.5']])
			for (const path of [typed, `${root}${sep}${typed}`]) {
				const run = lima(root, 'check', '--format', 'json', path)
				assert.deepStrictEqual(findingsOf(run).map(finding => [finding.file, finding.message]), [[found, numbers.get(found)]])
			}
			// The directory that the path leads to is walked, and the two spellings of one file are one file.
			const directory = ['link', '..'].join(sep)
			const walkedFrom = relative(root, realpathSync.native(`${root}${sep}${directory}`)) || '.'
			assert.deepStrictEqual(checked(root, directory, typed).files, checked(root, walkedFrom).files)
		})
	})
})

describe('one file under two spellings', () => {
	const twoCases = inTree({ 'demo/SKILL.md': '' }, root =>
		existsSync(join(root, 'DEMO', 'SKILL.MD')) ? false : 'the file system of the temporary directory tells DEMO from demo')
	test('where the file system knows no case, the spellings of a file are one file, and a skill by the name that the file system has', { skip: twoCases }, () => {
		inTree({ 'demo/SKILL.md': page('name: demo', 'description: Shows a skill. Use it when writing one.', 'v: 1.0') }, root => {
			// Each check of the file has these two findings. The directory of the skill is demo, whatever was typed.
			const once = (file: string) => [[file, 'lint/float-spelling'], [file, 'skills/unknown-field']]
			const found = (...paths: string[]) => findingsOf(lima(root, 'check', '--format', 'json', ...paths)).map(finding => [finding.file, finding.ruleId])
			assert.deepStrictEqual(found(native('DEMO/SKILL.MD')), once(native('DEMO/SKILL.MD')))
			assert.deepStrictEqual(found('demo', native('DEMO/SKILL.MD')), once(native('DEMO/SKILL.MD')))
			assert.deepStrictEqual(found(native('DEMO/SKILL.MD'), 'demo'), once(native('DEMO/SKILL.MD')))
			// A walk has the name of an entry from the file system, below the path as it was typed.
			assert.deepStrictEqual(found('DEMO', 'demo'), once(native('DEMO/SKILL.md')))
		})
	})
})

describe('a name that is not UTF-8', () => {
	// c, the byte E9, which is no UTF-8 without two bytes after it, and an extension.
	const named = (extension: string) => Buffer.from([0x63, 0xe9, ...Buffer.from(extension)])
	const at = (directory: string | Buffer, name: Buffer) => Buffer.concat([Buffer.from(directory), Buffer.from(sep), name])
	const noSuchName = inTree({}, root => {
		try {
			writeFileSync(at(root, named('.md')), '')
		} catch (error) {
			return `this file system does not take a name that is not UTF-8 (${(error as NodeJS.ErrnoException).code})`
		}
		return readdirSync(root, { encoding: 'buffer' }).some(name => name.equals(named('.md'))) ? false
			: 'this file system keeps another name than the bytes that it was given'
	})

	test('is reported with its bytes where the walk selects it, and the run is incomplete', { skip: noSuchName }, () => {
		inTree({ 'docs/a.md': flagged, 'docs/z.md': new Uint8Array([0x80]) }, root => {
			const docs = join(root, 'docs')
			writeFileSync(at(docs, named('.md')), flagged)
			// A file that the walk does not select, and a directory that it would enter.
			writeFileSync(at(docs, named('.txt')), flagged)
			mkdirSync(at(docs, named('')))
			writeFileSync(at(at(docs, named('')), Buffer.from('page.md')), flagged)
			assert.deepStrictEqual(checked(root), { status: 2, files: [native('docs/a.md')], stderr: [
				`lima: ${native('docs/c\uFFFD')}: has a name that is not valid UTF-8: bytes 63 e9\n`,
				`lima: ${native('docs/c\uFFFD.md')}: has a name that is not valid UTF-8: bytes 63 e9 2e 6d 64\n`,
				`lima: ${native('docs/z.md')}: is not valid UTF-8\n`,
			].join('') })
		})
	})
})

describe('a file on another volume', () => {
	const here = import.meta.dirname
	// Only Windows has volumes with roots of their own, and a test cannot make one.
	const oneVolume = inTree({}, root => parse(root).root.toLowerCase() === parse(here).root.toLowerCase()
		? 'the temporary directory and this package are on one volume' : false)
	test('is named by its absolute path, with / in an annotation', { skip: oneVolume }, () => {
		inTree({ 'a.md': flagged }, root => {
			const file = join(root, 'a.md')
			assert.deepStrictEqual(checked(here, file), { status: 0, stderr: '', files: [file] })
			const annotated = file.replaceAll(sep, '/').replaceAll(':', '%3A')
			assert.strictEqual(lima(here, 'check', '--format', 'github', file).stdout.split(',')[0], `::warning file=${annotated}`)
		})
	})
})
