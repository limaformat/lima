import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, parse, posix, relative, resolve, sep, win32 } from 'node:path'
import { UsageError } from '../src/arguments.ts'
import { eachFileOnce, excludedPaths, isExcluded, nameFrom, selectFiles, type ListEntries, type RealPath } from '../src/files.ts'
import { problemLines, type Problem } from '../src/lima.ts'
import { excludesNothing, findingsOf, inTree, lima, namesNothing, native, NO_FILE, page, refusedLink } from './run.ts'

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

/** The excluded paths of a run that leaves out nothing. */
const nothingExcluded: ReadonlySet<string> = new Set()

/** Fails the test where a path is reported as one that cannot be checked. */
const noProblem = (path: string, reason: string) => { assert.fail(`${path}: ${reason}`) }

/** What a system says that does not let a path be resolved. */
const refusal = (path: string) => Object.assign(new Error(`EACCES: permission denied, realpath '${path}'`), { code: 'EACCES' })

// What a listing says of an entry whose type the file system did not give, of a file and of a directory.
const untyped = {
	isBlockDevice: () => false, isCharacterDevice: () => false, isDirectory: () => false, isFIFO: () => false,
	isFile: () => false, isSocket: () => false, isSymbolicLink: () => false,
}
const file = { ...untyped, isFile: () => true }
const subdirectory = { ...untyped, isDirectory: () => true }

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

describe('an ignore file', () => {
	// The lines of the file name a file and a directory literally, as an excluded path would.
	test('is not read: a path that .gitignore names is checked, as a path of the command line and in a walk', () => {
		inTree({ '.gitignore': 'drafts/bad.md\nnotes\n', 'drafts/bad.md': flagged, 'notes/page.md': flagged }, root => {
			const all = ['drafts/bad.md', 'notes/page.md'].map(native)
			assert.deepStrictEqual(checked(root, native('drafts/bad.md')), { status: 0, stderr: '', files: [native('drafts/bad.md')] })
			assert.deepStrictEqual(checked(root), { status: 0, stderr: '', files: all })
			assert.deepStrictEqual(checked(root, '--exclude', 'notes', ...all), { status: 0, stderr: '', files: [native('drafts/bad.md')] })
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
		inTree({ 'picked.md': page('v: 1.0'), 'other/picked.md': page('w: 2.50'), 'other/dir/page.md': flagged, 'other/only.md': flagged }, root => {
			symlinkSync(join(root, 'other', 'dir'), join(root, 'link'), 'junction')
			// The spelling of this path, only.md, names nothing. Where the system finds a file for the path as it was
			// typed, the file is named by where it is, and not by a spelling that leads to no file.
			const only = ['link', '..', 'only.md'].join(sep)
			if (existsSync(`${root}${sep}${only}`)) assert.deepStrictEqual(checked(root, only), { status: 0, stderr: '', files: [native('other/only.md')] })
			else assert.deepStrictEqual(lima(root, 'check', only), { status: 2, stdout: '', stderr: namesNothing(only) })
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

describe('an excluded path', () => {
	const tree = {
		'README.md': flagged,
		'content/b.md': flagged,
		'content/draft/c.md': flagged,
		'content/drafts/a.md': flagged,
		'content/drafts/deep/d.mdx': flagged,
		'content/drafts-old/e.md': flagged,
		'content/drafts.md': flagged,
	}
	/** The files of the tree without these, in the order of the output. */
	const kept = (...left: string[]) => Object.keys(tree).filter(path => !left.includes(path)).sort().map(native)
	const drafts = ['content/drafts/a.md', 'content/drafts/deep/d.mdx']

	test('leaves out a directory with all that is under it, or a file, however the option is written and as often as it is given', () => {
		inTree(tree, root => {
			// The path is resolved as a path to check is: from the working directory, with its `..` and a separator at its end.
			for (const option of [['--exclude', native('content/drafts')], ['--exclude=content/drafts'], ['--exclude', 'content/drafts/'],
				[`--exclude=${join(root, 'content', 'drafts')}`], ['--exclude', native('./content/../content/drafts')]])
				assert.deepStrictEqual(checked(root, ...option), { status: 0, stderr: '', files: kept(...drafts) }, option.join(' '))
			// After the paths as before them.
			assert.deepStrictEqual(checked(root, 'content', 'README.md', '--exclude', native('content/drafts')), { status: 0, stderr: '', files: kept(...drafts) })
			assert.deepStrictEqual(checked(join(root, 'content'), '--exclude', 'drafts'),
				{ status: 0, stderr: '', files: ['b.md', 'draft/c.md', 'drafts-old/e.md', 'drafts.md'].map(native) })
			assert.deepStrictEqual(checked(root, '--exclude', 'README.md', `--exclude=${native('content/drafts/deep')}`, '--exclude', native('content/b.md')),
				{ status: 0, stderr: '', files: kept('README.md', 'content/drafts/deep/d.mdx', 'content/b.md') })
		})
	})

	// The directory drafts-old, the file drafts.md and the directory draft are beside the directory drafts, not under it.
	test('is above an entry by whole parts of a path: drafts leaves out neither drafts-old nor drafts.md', () => {
		inTree(tree, root => {
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts')), { status: 0, stderr: '', files: kept(...drafts) })
			// The same of the files that the paths name.
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts'), ...Object.keys(tree).map(native)),
				{ status: 0, stderr: '', files: kept(...drafts) })
		})
	})

	// The paths of Windows and of POSIX, each with a root, which ends with its separator: a drive, a share, and `/`.
	test('is above an entry by whole parts of a path in the paths of another system too', () => {
		const excluded = new Set(['C:\\site\\content\\drafts', 'D:\\'])
		for (const path of ['C:\\site\\content\\drafts', 'C:\\site\\content\\drafts\\a.md', 'C:\\site\\content\\drafts\\deep\\d.mdx', 'D:\\', 'D:\\notes\\a.md'])
			assert.ok(isExcluded(path, excluded, win32), path)
		// A real path has the spelling of the file system, so Drafts is another entry here: the system folds the case of
		// an excluded path where it resolves the path, and nothing folds it afterwards.
		for (const path of ['C:\\site\\content\\drafts-old\\e.md', 'C:\\site\\content\\drafts.md', 'C:\\site\\content\\draft\\c.md', 'C:\\site\\content',
			'C:\\', 'E:\\site\\content\\drafts\\a.md', 'C:\\site\\content\\Drafts\\a.md'])
			assert.ok(!isExcluded(path, excluded, win32), path)
		// The root of a share, as Windows spells it.
		const share = new Set([win32.resolve('\\\\server\\share')])
		assert.deepStrictEqual(share, new Set(['\\\\server\\share\\']))
		for (const path of ['\\\\server\\share\\', '\\\\server\\share\\docs\\a.md']) assert.ok(isExcluded(path, share, win32), path)
		for (const path of ['\\\\server\\shared\\a.md', '\\\\other\\share\\a.md']) assert.ok(!isExcluded(path, share, win32), path)
		assert.ok(isExcluded('/site/content/drafts/a.md', new Set(['/site/content/drafts']), posix))
		assert.ok(!isExcluded('/site/content/drafts-old/e.md', new Set(['/site/content/drafts']), posix))
		assert.ok(isExcluded('/site/a.md', new Set(['/']), posix))
		assert.ok(!isExcluded('/site/a.md', new Set(), posix))
	})

	// The decision: an excluded directory holds for a file in it that a path names, as a hook names each file of a commit.
	test('leaves out a file or a directory that a path names, under it or itself, without a line', () => {
		inTree(tree, root => {
			const named = ['README.md', 'content/drafts/a.md', 'content/drafts/deep/d.mdx', 'content/drafts/deep', 'content/b.md'].map(native)
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts'), '--exclude', native('content/b.md'), ...named),
				{ status: 0, stderr: '', files: ['README.md'] })
		})
	})

	// The decision: a path whose spelling is under an excluded path is left out before the system is asked for it. So it
	// is not said to name nothing, under an excluded directory or under an excluded file, and beside them it is.
	test('leaves out a path under it by its spelling, which is not asked for: one that names nothing, and one under a file', () => {
		inTree(tree, root => {
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts'), native('content/drafts/absent.md'), native('content/drafts/absent/page.md'), 'README.md'),
				{ status: 0, stderr: '', files: ['README.md'] })
			const beside = native('content/drafts-old/absent.md')
			assert.deepStrictEqual(lima(root, 'check', '--exclude', native('content/drafts'), beside), { status: 2, stdout: '', stderr: namesNothing(beside) })
			// No path is under a file, and one that is spelled so names nothing, until the file is excluded.
			const underFile = [native('content/b.md/child.md'), `${native('content/b.md')}${sep}`]
			for (const path of underFile) assert.deepStrictEqual(lima(root, 'check', path), { status: 2, stdout: '', stderr: namesNothing(path) })
			assert.deepStrictEqual(checked(root, '--exclude', native('content/b.md'), ...underFile, 'README.md'), { status: 0, stderr: '', files: ['README.md'] })
		})
	})

	// A file with a literal asterisk in its name, which Windows does not take.
	const noAsterisk = inTree({}, root => {
		try {
			writeFileSync(join(root, '*.md'), '')
			return false
		} catch (error) {
			return `this file system does not take a name with an asterisk (${(error as NodeJS.ErrnoException).code})`
		}
	})
	test('is literal: an asterisk is a letter of a name, and no pattern', { skip: noAsterisk }, () => {
		inTree({ '*.md': flagged, 'other.md': flagged }, root => {
			assert.deepStrictEqual(checked(root, '--exclude=*.md', '--', '*.md', 'other.md'), { status: 0, stderr: '', files: ['other.md'] })
			assert.deepStrictEqual(checked(root, '--exclude=*.md'), { status: 0, stderr: '', files: ['other.md'] })
		})
	})

	test('is not read: no excluded directory is listed, and no excluded entry is asked what it is', async () => {
		await inTree(files, async root => {
			const listed: string[] = []
			// The entries without their types, so that each one that is not left out is asked what it is. In docs, a file
			// that is not there: asked, it would be reported.
			const list: ListEntries = async directory => {
				listed.push(relative(root, directory))
				const names = readdirSync(directory, { encoding: 'buffer' })
				if (directory === join(root, 'docs')) names.push(Buffer.from('gone.md'))
				return names.map(name => ({ name, type: untyped }))
			}
			const excluded = await excludedPaths([join(root, 'docs', 'nested'), join(root, '.github', 'skills')])
			assert.deepStrictEqual(excluded, { paths: new Set([join(root, 'docs', 'nested'), join(root, '.github', 'skills')]), missing: [] })
			const selected = await selectFiles([root], new Set([...excluded.paths, join(root, 'docs', 'gone.md')]), noProblem, list)
			assert.deepStrictEqual(selected.map(({ path }) => relative(root, path)), ['README.md', 'docs/UPPER.MD', 'docs/guide.markdown'].map(native))
			assert.deepStrictEqual(listed.sort(), ['', '.github', 'docs'])
		})
	})

	// A directory that may be neither listed nor searched. A user whom no mode restricts lists it, and Windows does not
	// read a mode so. Linux resolves the path of the directory and of nothing in it, and macOS does not resolve the
	// directory either (exit-status.test.ts).
	const noClosedDirectory = inTree({ 'closed/x.md': '' }, root => {
		const closed = join(root, 'closed')
		chmodSync(closed, 0o000)
		try {
			readdirSync(closed)
			return 'this user or system lists a directory whatever its mode'
		} catch {
			return false
		} finally {
			chmodSync(closed, 0o700)
		}
	})
	test('is not read: a directory that cannot be read leaves the run complete once it is excluded', { skip: noClosedDirectory }, () => {
		inTree({ 'a.md': flagged, 'closed/c.md': flagged, 'closed/deep/d.md': flagged, 'closed/deep/sub/e.md': flagged }, root => {
			chmodSync(join(root, 'closed'), 0o000)
			try {
				assert.strictEqual(checked(root).status, 2)
				assert.deepStrictEqual(checked(root, '--exclude', 'closed'), { status: 0, stderr: '', files: ['a.md'] })
				assert.deepStrictEqual(checked(root, '--exclude', 'closed', 'closed', 'a.md'), { status: 0, stderr: '', files: ['a.md'] })
				// What a path names in the directory is not asked for either: the system would refuse each of these paths.
				const beside = native('closed/c.md')
				const within = [native('closed/deep'), native('closed/deep/d.md'), ['closed', 'deep', '.', 'sub', 'e.md'].join(sep)]
				assert.strictEqual(checked(root, 'a.md', beside, ...within).status, 2)
				assert.deepStrictEqual(checked(root, '--exclude', 'closed', 'a.md', beside, ...within), { status: 0, stderr: '', files: ['a.md'] })
				// The system refuses an excluded path in the directory too. The path is known by its spelling, however it was
				// typed, nothing is said of it, and it leaves out no path beside it.
				for (const excluded of [native('closed/deep'), `${native('closed/deep')}${sep}`, ['closed', '.', 'deep'].join(sep), ['closed', 'deep', 'sub', '..'].join(sep)]) {
					assert.deepStrictEqual(checked(root, '--exclude', excluded, 'a.md', ...within), { status: 0, stderr: '', files: ['a.md'] }, excluded)
					assert.strictEqual(checked(root, '--exclude', excluded, 'a.md', beside).status, 2, excluded)
				}
			} finally {
				chmodSync(join(root, 'closed'), 0o700)
			}
		})
	})

	// The limit: a path is left out by its spelling and by where it ends. Where the system may not search the excluded
	// directory, it does not resolve this link, and the link is a path that cannot be checked. Whether the directory
	// may be read makes no difference: the system resolves the link through a directory that it may only search.
	test('does not hold for a link from outside into an excluded directory that may not be searched: the link is reported', { skip: noClosedDirectory || noFileLink }, () => {
		inTree({ 'a.md': flagged, 'drafts/bad.md': flagged }, root => {
			symlinkSync(join(root, 'drafts', 'bad.md'), join(root, 'alias.md'), 'file')
			const withMode = (mode: number) => {
				chmodSync(join(root, 'drafts'), mode)
				try {
					return checked(root, '--exclude', 'drafts', 'alias.md', 'a.md')
				} finally {
					chmodSync(join(root, 'drafts'), 0o700)
				}
			}
			for (const mode of [0o700, 0o111]) assert.deepStrictEqual(withMode(mode), { status: 0, stderr: '', files: ['a.md'] }, mode.toString(8))
			const { status, files, stderr } = withMode(0o000)
			assert.deepStrictEqual({ status, files }, { status: 2, files: ['a.md'] })
			assert.ok(stderr.startsWith('lima: alias.md: ') && stderr.indexOf('\n') === stderr.length - 1, stderr)
		})
	})

	// The decision: an excluded path that the system refuses keeps its spelling, and nothing is reported for it. This
	// system stands for macOS, which resolves neither a directory that may not be read nor what is in it.
	test('is known by its spelling alone where the system does not resolve it, and no path under it is asked for', async () => {
		await inTree({ 'a.md': flagged, 'closed/c.md': flagged, 'closed/deep/d.md': flagged }, async root => {
			const closed = join(root, 'closed')
			const asked: string[] = []
			const realPath: RealPath = async path => {
				asked.push(path)
				if (resolve(path).startsWith(closed)) throw refusal(path)
				return realpathSync.native(path)
			}
			const listed: string[] = []
			const list: ListEntries = async directory => {
				listed.push(relative(root, directory))
				return readdirSync(directory, { withFileTypes: true }).map(entry => ({ name: entry.name, type: entry }))
			}
			const within = [join(closed, 'c.md'), join(closed, 'deep'), join(closed, 'deep', 'd.md')]

			const excluded = await excludedPaths([closed], realPath)
			assert.deepStrictEqual(excluded, { paths: new Set([closed]), missing: [] })
			// The walk passes the directory by, and a path that names it or an entry in it is left out without a line. The
			// system is asked for the one path that is not left out, as a run without an excluded path asks for it.
			asked.length = 0
			const selected = await selectFiles([root, closed, `${closed}${sep}`, ...within], excluded.paths, noProblem, list, realPath)
			assert.deepStrictEqual(selected.map(({ path }) => relative(root, path)), ['a.md'])
			assert.deepStrictEqual(listed, [''])
			assert.deepStrictEqual(asked, [root, root])
			// Not excluded, each of them is a path that could not be checked.
			const problems: string[] = []
			await selectFiles([closed, ...within], nothingExcluded, path => { problems.push(path) }, list, realPath)
			assert.strictEqual(problems.length, 4)
			// An excluded path in the directory is known so too, without its `.` and `..` and the separator at its end.
			const typed = [within[1]!, `${within[1]}${sep}`, [closed, '.', 'deep'].join(sep), [closed, 'deep', 'sub', '..'].join(sep)]
			assert.deepStrictEqual(await excludedPaths(typed, realPath), { paths: new Set([within[1]]), missing: [] })
		})
	})

	// A system that resolves no path. An excluded path is asked for once and no path above it is, so the root of a share
	// on Windows, which is its own directory, ends no search: there is none.
	test('is asked for once where the system resolves no path at all, a root too', async () => {
		const asked: string[] = []
		const realPath: RealPath = async path => {
			asked.push(path)
			throw refusal(path)
		}
		const paths = [parse(process.cwd()).root, '\\\\server\\share', '\\\\server\\share\\', 'a.md']
		assert.deepStrictEqual(await excludedPaths(paths, realPath), { paths: new Set(paths.map(path => resolve(path))), missing: [] })
		assert.deepStrictEqual(asked, paths)
	})

	// Windows resolves a path by its spelling before the system sees it, and a separator at its end with it. This
	// system stands for it on every other.
	test('with a separator at its end is a directory, and names nothing where the system resolves it to a file', async () => {
		await inTree({ 'a.md': flagged, 'docs/b.md': flagged }, async root => {
			// For this system, alias.md is a link to a.md, which no file system needs to make.
			const alias = join(root, 'alias.md')
			const realPath: RealPath = async path => {
				const typed = path.endsWith(sep) ? path.slice(0, -1) : path
				return realpathSync.native(typed === alias ? join(root, 'a.md') : typed)
			}
			const [file, directory] = [`${join(root, 'a.md')}${sep}`, `${join(root, 'docs')}${sep}`]
			assert.deepStrictEqual(await excludedPaths([file, directory], realPath), { paths: new Set([join(root, 'docs')]), missing: [file] })
			// The same of a path to check.
			await assert.rejects(selectFiles([file], nothingExcluded, noProblem, undefined, realPath), UsageError)
			assert.deepStrictEqual((await selectFiles([directory], nothingExcluded, noProblem, undefined, realPath)).map(({ path }) => path), [join(root, 'docs', 'b.md')])
			// A path names nothing with an excluded path as without one: the link with a separator at its end is asked
			// whether it is a directory before where it leads is compared with the excluded file.
			const excluded = new Set([join(root, 'a.md')])
			for (const paths of [nothingExcluded, excluded])
				await assert.rejects(selectFiles([`${alias}${sep}`], paths, noProblem, undefined, realPath), UsageError)
			assert.deepStrictEqual(await selectFiles([alias], excluded, noProblem, undefined, realPath), [])
			// As an excluded path it names nothing too, before the excluded file and after it.
			for (const paths of [[join(root, 'a.md'), `${alias}${sep}`], [`${alias}${sep}`, join(root, 'a.md')]])
				assert.deepStrictEqual(await excludedPaths(paths, realPath), { paths: excluded, missing: [`${alias}${sep}`] })
		})
	})

	// The decision: a path is left out where its real path is under an excluded path, so no link brings an entry back.
	test('holds for a link into an excluded directory, to a directory of it or to a file', { skip: noFileLink || noDirectoryLink }, () => {
		inTree(tree, root => {
			symlinkSync(join(root, 'content', 'drafts'), join(root, 'linked'), 'junction')
			symlinkSync(join(root, 'content', 'drafts', 'deep'), join(root, 'deep'), 'junction')
			symlinkSync(join(root, 'content', 'drafts', 'a.md'), join(root, 'alias.md'), 'file')
			// Without the excluded path, each link leads to its file, which is named by the first of its paths.
			assert.deepStrictEqual(checked(root, 'linked', 'deep', 'alias.md').files, ['alias.md', native('deep/d.mdx')])
			for (const excluded of ['content/drafts', 'content'].map(native)) {
				assert.deepStrictEqual(checked(root, '--exclude', excluded, 'linked', `linked${sep}`, native('linked/a.md'), native('linked/deep'), 'deep', 'alias.md', 'README.md'),
					{ status: 0, stderr: '', files: ['README.md'] }, excluded)
			}
			// A link to a directory above the excluded one still leads to what is not excluded.
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts/deep'), 'linked', 'deep'),
				{ status: 0, stderr: '', files: [native('linked/a.md')] })
		})
	})

	test('holds in a directory that a link leads to, and is the entry that its links lead to as well', { skip: noDirectoryLink }, () => {
		inTree(tree, root => {
			symlinkSync(join(root, 'content'), join(root, 'pages'), 'junction')
			symlinkSync(join(root, 'content', 'drafts'), join(root, 'linked'), 'junction')
			// The walk of the link reads the directory content, where drafts is excluded.
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts'), 'pages'),
				{ status: 0, stderr: '', files: ['pages/b.md', 'pages/draft/c.md', 'pages/drafts-old/e.md', 'pages/drafts.md'].map(native) })
			// An excluded path through a link, or one that is a link, is the directory that the system finds for it too.
			for (const excluded of [native('pages/drafts'), 'linked', `linked${sep}`])
				assert.deepStrictEqual(checked(root, '--exclude', excluded), { status: 0, stderr: '', files: kept(...drafts) }, excluded)
			// By its spelling it is the link as well: a path under the link is left out, and is not said to name nothing.
			assert.deepStrictEqual(checked(root, '--exclude', 'linked', native('linked/absent.md'), 'README.md'), { status: 0, stderr: '', files: ['README.md'] })
		})
	})

	// The directory is known by its spelling alone here, through the link `pages`. A walk has two paths for an entry,
	// where it is and how it was reached, and passes the directory by where either is the excluded path. By the path
	// without the link, the directory is another spelling, which is the limit of a path that is not resolved.
	test('is passed by in a walk by the path that reached it, where the system does not resolve it', { skip: noDirectoryLink }, async () => {
		await inTree(tree, async root => {
			symlinkSync(join(root, 'content'), join(root, 'pages'), 'junction')
			const realPath: RealPath = async path => {
				if (path.endsWith(`${sep}drafts`)) throw refusal(path)
				return realpathSync.native(path)
			}
			const excluded = await excludedPaths([join(root, 'pages', 'drafts')], realPath)
			assert.deepStrictEqual(excluded, { paths: new Set([join(root, 'pages', 'drafts')]), missing: [] })
			const reached = async (path: string) => (await selectFiles([path], excluded.paths, noProblem, undefined, realPath)).map(file => relative(root, file.reached))
			assert.deepStrictEqual(await reached(join(root, 'pages')), ['pages/b.md', 'pages/draft/c.md', 'pages/drafts-old/e.md', 'pages/drafts.md'].map(native))
			assert.deepStrictEqual(await reached(join(root, 'content')), kept('README.md'))
		})
	})

	// The decision: a path is left out where its spelling is under an excluded path, wherever it leads. A walk would
	// not reach these links either.
	test('holds for a link in an excluded directory that leads out of it', { skip: noFileLink || noDirectoryLink }, () => {
		inTree(tree, root => {
			const out = native('content/drafts/out.md')
			const away = native('content/drafts/away')
			symlinkSync(join(root, 'README.md'), join(root, out), 'file')
			symlinkSync(join(root, 'content', 'draft'), join(root, away), 'junction')
			// Without the excluded path, each link leads to its file.
			assert.deepStrictEqual(checked(root, out, away).files, [native('content/drafts/away/c.md'), out])
			assert.deepStrictEqual(checked(root, '--exclude', native('content/drafts'), out, away, `${away}${sep}`, native('content/b.md')),
				{ status: 0, stderr: '', files: [native('content/b.md')] })
			// The link as an excluded path is the link, by its spelling, and what it leads to, which a walk finds.
			assert.deepStrictEqual(checked(root, '--exclude', out, out, native('content/b.md')), { status: 0, stderr: '', files: [native('content/b.md')] })
			assert.deepStrictEqual(checked(root, '--exclude', out), { status: 0, stderr: '', files: kept('README.md') })
		})
	})

	// `drafts/out` leads to a directory outside, where the system finds keep.md, and the system finds nothing where it
	// may not search drafts. The spelling decides before the system is asked, so the result is the same.
	test('holds for a path through a link in an excluded directory, whether or not the system resolves the path', { skip: noDirectoryLink }, () => {
		inTree({ 'a.md': flagged, 'drafts/deep/d.md': flagged, 'outside/keep.md': flagged }, root => {
			const drafts = join(root, 'drafts')
			symlinkSync(join(root, 'outside'), join(drafts, 'out'), 'junction')
			symlinkSync(drafts, join(root, 'portal'), 'junction')
			const through = [native('drafts/out/keep.md'), ['drafts', 'out', '.', 'keep.md'].join(sep), native('drafts/out')]
			assert.deepStrictEqual(checked(root, through[0]!).files, [through[0]])
			const leftOut = () => assert.deepStrictEqual(checked(root, '--exclude', 'drafts', ...through, 'a.md'), { status: 0, stderr: '', files: ['a.md'] })
			leftOut()
			if (!noClosedDirectory) {
				chmodSync(drafts, 0o000)
				try {
					leftOut()
				} finally {
					chmodSync(drafts, 0o700)
				}
			}
			// A spelling is without its `.` and `..`: this one is a.md, beside the directory.
			assert.deepStrictEqual(checked(root, '--exclude', 'drafts', ['drafts', 'deep', '..', '..', 'a.md'].join(sep)), { status: 0, stderr: '', files: ['a.md'] })
			// The limit: a path is not judged by the links that it passes through. `portal` leads into the directory and
			// `out` leads out of it again, so neither the spelling of the first path nor where it ends is under drafts.
			const passing = native('portal/out/keep.md')
			assert.deepStrictEqual(checked(root, '--exclude', 'drafts', passing, native('portal/deep/d.md')), { status: 0, stderr: '', files: [passing] })
		})
	})

	// The decision: the system is asked for a path as a run asked before there was the option: for the path as it was
	// typed, and for its spelling from the working directory. A path that its spelling leaves out is asked nothing.
	test('asks the system nothing for a path that its spelling leaves out, and for any other what a run without it asks', async () => {
		await inTree(tree, async root => {
			const asked: string[] = []
			const realPath: RealPath = async path => {
				asked.push(path)
				return realpathSync.native(path)
			}
			const content = join(root, 'content')
			const paths = [join(content, 'b.md'), join(content, 'drafts.md'), `${content}${sep}.${sep}draft${sep}c.md`, join(root, 'README.md')]
			const asAlways = paths.flatMap(path => [path, resolve(path)])
			assert.strictEqual((await selectFiles(paths, nothingExcluded, noProblem, undefined, realPath)).length, 4)
			assert.deepStrictEqual(asked, asAlways)
			asked.length = 0
			const under = [join(content, 'drafts', 'a.md'), `${content}${sep}drafts${sep}.${sep}deep`, join(content, 'drafts', 'absent.md')]
			assert.strictEqual((await selectFiles([...under, ...paths], new Set([join(content, 'drafts')]), noProblem, undefined, realPath)).length, 4)
			assert.deepStrictEqual(asked, asAlways)
		})
	})

	// `jump` leads to raw/deep. The system resolves `jump/../omit` to raw/omit where it follows the link first, as POSIX
	// does, and to omit where it reads a path by its spelling, as Windows does. Both are left out: the directory that
	// the spelling names, and the one that the system finds for the path as it was typed, which this test asks it too.
	test('with .. after a link to a directory leaves out the directory of its spelling and the one that the system finds', { skip: noDirectoryLink }, () => {
		inTree({ 'omit/page.md': flagged, 'raw/omit/page.md': flagged, 'raw/deep/page.md': flagged }, root => {
			symlinkSync(join(root, 'raw', 'deep'), join(root, 'jump'), 'junction')
			const typed = ['jump', '..', 'omit'].join(sep)
			const found = relative(root, realpathSync.native(`${root}${sep}${typed}`))
			if (sep === '/') assert.strictEqual(found, 'raw/omit')
			const leftOut = [native('omit/page.md'), join(found, 'page.md')]
			const all = ['omit/page.md', 'raw/deep/page.md', 'raw/omit/page.md'].map(native)
			for (const excluded of [typed, `${root}${sep}${typed}`])
				assert.deepStrictEqual(checked(root, `--exclude=${excluded}`), { status: 0, stderr: '', files: all.filter(path => !leftOut.includes(path)) })
		})
	})

	// The limit of an excluded path with `..` after a link, where the system follows the link first, as POSIX does:
	// the path is the directory docs/drafts by its spelling and other/drafts for the system, and neither is the real
	// path of real/drafts. A walk through the link `docs` reaches that directory as docs/drafts and passes it by. By its
	// own name, as a hook names a file of a commit, the file in it is under no excluded path, and it is checked.
	test('with .. after a link holds for a walk that reaches a directory by its spelling, and not for the name of a file in it', { skip: noDirectoryLink }, () => {
		inTree({ 'real/drafts/bad.md': flagged, 'other/drafts/bad.md': flagged, 'other/deep/page.md': flagged, 'ok.md': flagged }, root => {
			symlinkSync(join(root, 'real'), join(root, 'docs'), 'junction')
			symlinkSync(join(root, 'other', 'deep'), join(root, 'real', 'link'), 'junction')
			const typed = ['docs', 'link', '..', 'drafts'].join(sep)
			const found = relative(root, realpathSync.native(`${root}${sep}${typed}`))
			if (sep === '/') assert.strictEqual(found, 'other/drafts')
			assert.deepStrictEqual(checked(root, `--exclude=${typed}`, 'docs', 'ok.md'), { status: 0, stderr: '', files: ['ok.md'] })
			const named = native('real/drafts/bad.md')
			assert.deepStrictEqual(checked(root, `--exclude=${typed}`, '--', named, 'ok.md'),
				{ status: 0, stderr: '', files: found === native('real/drafts') ? ['ok.md'] : ['ok.md', named] })
		})
	})

	// An excluded path names nothing where the system finds no entry for it. A FIFO is an entry: a path that names it
	// cannot be checked, and excluded it is left out as any other entry, without a line. Only POSIX has a FIFO: the
	// command of that name in Git Bash on Windows succeeds and leaves no entry that the system sees.
	const makeFifo = (path: string) => spawnSync('mkfifo', [path], { timeout: 30_000 }).status === 0 &&
		lstatSync(path, { throwIfNoEntry: false })?.isFIFO() === true
	const noFifo = inTree({}, root => makeFifo(join(root, 'pipe')) ? false : 'this system does not make a FIFO for the test')
	test('that is neither a file nor a directory is an entry, and is left out without a line', { skip: noFifo }, () => {
		inTree({ 'a.md': flagged }, root => {
			assert.ok(makeFifo(join(root, 'pipe.md')))
			assert.deepStrictEqual(checked(root, 'pipe.md', 'a.md'), { status: 2, stderr: 'lima: pipe.md: is neither a file nor a directory\n', files: ['a.md'] })
			assert.deepStrictEqual(checked(root, '--exclude', 'pipe.md', 'pipe.md', 'a.md'), { status: 0, stderr: '', files: ['a.md'] })
			assert.deepStrictEqual(checked(root, '--exclude', 'pipe.md'), { status: 0, stderr: '', files: ['a.md'] })
		})
	})

	// The decision: an entry is known by its path and by nothing else. Another name of a file is another path, so it is
	// another entry, and it is checked.
	const noSecondName = inTree({ 'first.md': '' }, root => {
		try {
			linkSync(join(root, 'first.md'), join(root, 'second.md'))
			return false
		} catch (error) {
			return `this file system does not give a file a second name (${(error as NodeJS.ErrnoException).code})`
		}
	})
	test('does not leave out another name of an excluded file', { skip: noSecondName }, () => {
		inTree({ 'drafts/bad.md': flagged, 'a.md': flagged }, root => {
			linkSync(join(root, 'drafts', 'bad.md'), join(root, 'outside.md'))
			const excluded = `--exclude=${native('drafts/bad.md')}`
			assert.deepStrictEqual(checked(root, excluded, 'outside.md', native('drafts/bad.md')), { status: 0, stderr: '', files: ['outside.md'] })
			assert.deepStrictEqual(checked(root, excluded), { status: 0, stderr: '', files: ['a.md', 'outside.md'] })
			assert.deepStrictEqual(checked(root, '--exclude=drafts', 'outside.md'), { status: 0, stderr: '', files: ['outside.md'] })
		})
	})

	test('keeps the hard link that the argument names whichever path the system returns for the file', { skip: noSecondName }, async () => {
		await inTree({ 'drafts/bad.md': flagged }, async root => {
			const inside = join(root, 'drafts', 'bad.md')
			const beside = join(root, 'drafts', 'keep.md')
			const outside = join(root, 'outside.md')
			linkSync(inside, beside)
			linkSync(inside, outside)
			const names = [inside, beside, outside]
			for (const answer of names) {
				const realPath: RealPath = async path => names.includes(path) ? answer : realpathSync.native(path)
				const excluded = await excludedPaths([inside], realPath)
				assert.deepStrictEqual(excluded, { paths: new Set([inside]), missing: [] })
				for (const paths of [names, [root]]) {
					const selected = await selectFiles(paths, excluded.paths, noProblem, undefined, realPath)
					assert.deepStrictEqual(selected.map(({ path, reached }) => [path, reached]), [[beside, beside], [outside, outside]])
				}
			}
		})
	})

	test('a hard link keeps the case of its final name as typed', { skip: noSecondName }, async () => {
		await inTree({ 'Outside.md': flagged }, async root => {
			const outside = join(root, 'Outside.md')
			const upper = join(root, 'OUTSIDE.MD')
			linkSync(outside, join(root, 'second.md'))
			// On a case-sensitive volume an extra link makes the lookup in the other case succeed.
			if (!existsSync(upper)) linkSync(outside, upper)
			const realPath: RealPath = async path => path === upper || path === outside ? outside : realpathSync.native(path)
			const selected = await selectFiles([outside, upper], nothingExcluded, noProblem, undefined, realPath)
			assert.deepStrictEqual(selected.map(file => file.path), [upper, outside])
			assert.deepStrictEqual(await excludedPaths([upper], realPath), { paths: new Set([upper]), missing: [] })
		})
	})

	test('a final symbolic link takes the native path and .. reaches the hard link the system finds', { skip: noSecondName || noFileLink || noDirectoryLink }, async () => {
		await inTree({ 'page.md': flagged, 'docs/deep/other.md': flagged }, async root => {
			const first = join(root, 'page.md')
			const second = join(root, 'docs', 'page.md')
			linkSync(first, second)
			symlinkSync(join(root, 'docs', 'deep'), join(root, 'jump'), 'junction')
			const alias = join(root, 'alias.md')
			symlinkSync(first, alias, 'file')
			const realPath: RealPath = async path => path === alias || path === first ? second : realpathSync.native(path)
			assert.deepStrictEqual(await excludedPaths([alias], realPath), { paths: new Set([alias, second]), missing: [] })

			// On POSIX the two spellings reach different hard links to the same file. On Windows they both reach first.
			const parent = [root, 'jump', '..'].join(sep)
			const expected = join(realpathSync.native(parent), 'page.md')
			const selected = await selectFiles([parent + sep + 'page.md'], nothingExcluded, noProblem, undefined, realPath)
			assert.deepStrictEqual(selected.map(({ path, reached }) => [path, reached]), [[expected, expected]])
		})
	})

	// The decision: a typing error shows, and a directory that is gone breaks no run. The system finds no entry for a
	// path under a file either, with a separator at its end or with a name.
	test('that names nothing has one line on standard error, and the run and its status are as without it', () => {
		inTree(tree, root => {
			const absent = [native('content/absent'), '**/drafts', 'README.md/', `README.md${sep}`, native('README.md/absent.md')]
			const lines = [...new Set(absent)].map(excludesNothing).join('')
			const options = absent.flatMap(path => ['--exclude', path])
			// Given twice, a path has its line once.
			assert.deepStrictEqual(checked(root, ...options, `--exclude=${absent[0]}`), { status: 0, stderr: lines, files: kept() })
			assert.deepStrictEqual(checked(root, ...options, '--fail-on-warnings'), { status: 1, stderr: lines, files: kept() })
			// The paths that name an entry are excluded all the same.
			assert.deepStrictEqual(checked(root, '--exclude', '**/drafts', '--exclude', native('content/drafts')),
				{ status: 0, stderr: excludesNothing('**/drafts'), files: kept(...drafts) })
			// Nothing is left out for such a path, by its spelling either: a path to check under it names nothing.
			const under = native('content/absent/page.md')
			assert.deepStrictEqual(lima(root, 'check', '--exclude', absent[0]!, under), { status: 2, stdout: '', stderr: namesNothing(under) })
			// A usage error is all that its run says.
			assert.deepStrictEqual(lima(root, 'check', '--exclude', '**/drafts', 'absent.md'), { status: 2, stdout: '', stderr: namesNothing('absent.md') })
		})
	})

	test('that names nothing leaves a run incomplete that is incomplete without it', () => {
		inTree({ ...tree, 'broken.md': new Uint8Array([0x80]) }, root => {
			assert.deepStrictEqual(checked(root, '--exclude', 'absent'),
				{ status: 2, stderr: `${excludesNothing('absent')}lima: broken.md: is not valid UTF-8\n`, files: kept() })
		})
	})

	// The decision: name and case are compared as the file system compares them. The system resolves the path, and this
	// test asks it too. Where it tells the cases apart, CONTENT/Drafts names nothing. Where it knows no case, it gives
	// the directory in the case that is stored, as macOS and Windows do, or in the case that was typed, as a volume of
	// Linux does: the limit, which the next test has on every system that lets it make a link.
	test('in another case is the entry that the file system finds for it, or names nothing', () => {
		inTree({ 'content/drafts/a.md': flagged, 'content/b.md': flagged }, root => {
			const typed = native('CONTENT/Drafts')
			const kept = native('content/b.md')
			const stored = native('content/drafts/a.md')
			let found
			try {
				found = relative(root, realpathSync.native(join(root, typed)))
			} catch {
				assert.deepStrictEqual(checked(root, '--exclude', typed), { status: 0, stderr: excludesNothing(typed), files: [kept, stored] })
				return
			}
			// A walk has the directory in the case that is stored.
			const asStored = found === native('content/drafts')
			assert.deepStrictEqual(checked(root, '--exclude', typed), { status: 0, stderr: '', files: asStored ? [kept] : [kept, stored] })
			// A file that a path names in the case of the excluded path is left out by its spelling. In yet another case,
			// it is the file under the excluded directory where the system resolves it to the case that is stored.
			for (const named of [join(typed, 'a.md'), ...asStored ? [native('Content/DRAFTS/A.MD')] : []])
				assert.deepStrictEqual(checked(root, '--exclude', typed, named, kept), { status: 0, stderr: '', files: [kept] }, named)
		})
	})

	// The limit: a volume of Linux that knows no case resolves a path in the case that it was typed in, as this system
	// does. Where the file system tells CONTENT from content, a link stands for the second spelling of the directory.
	// The excluded path is known in the case that it was typed in, a walk has the names that a directory lists under
	// its own path as it was typed, and nothing folds a case afterwards.
	test('is known in the case that it was typed in where the system resolves it so, and holds for a walk in that case alone', { skip: noDirectoryLink }, async () => {
		await inTree({ 'content/drafts/a.md': flagged, 'content/b.md': flagged }, async root => {
			if (!existsSync(join(root, 'CONTENT'))) symlinkSync(join(root, 'content'), join(root, 'CONTENT'), 'junction')
			const asTyped: RealPath = async path => resolve(path)
			const reached = async (excluded: string, ...paths: string[]) => {
				const { paths: left } = await excludedPaths([join(root, excluded)], asTyped)
				return (await selectFiles(paths.map(path => join(root, path)), left, noProblem, undefined, asTyped)).map(file => relative(root, file.reached))
			}
			assert.deepStrictEqual(await reached(native('CONTENT/drafts'), 'CONTENT'), [native('CONTENT/b.md')])
			assert.deepStrictEqual(await reached(native('content/drafts'), 'CONTENT'), ['CONTENT/b.md', 'CONTENT/drafts/a.md'].map(native))
			// A path of the command line is left out in the case of the excluded path, and checked in another.
			assert.deepStrictEqual(await reached(native('CONTENT/drafts'), native('CONTENT/drafts/a.md'), native('content/drafts/a.md')), [native('content/drafts/a.md')])
		})
	})

	test('that is a link without a real path is known by its spelling, and is left out as any other entry', { skip: noFileLink }, () => {
		inTree({ 'a.md': flagged }, root => {
			// A link to itself, which a path cannot check.
			symlinkSync('loop.md', join(root, 'loop.md'), 'file')
			assert.strictEqual(checked(root, 'loop.md', 'a.md').status, 2)
			assert.deepStrictEqual(checked(root, '--exclude', 'loop.md', 'loop.md', 'a.md'), { status: 0, stderr: '', files: ['a.md'] })
			assert.deepStrictEqual(checked(root, '--exclude', 'loop.md'), { status: 0, stderr: '', files: ['a.md'] })
		})
	})

	// The text of the byte FF is U+FFFD, which the excluded path has in its name: the name of the bytes is another
	// entry, and it is reported, not left out. No file system needs to take such a name for this.
	test('does not leave out a name that is not text and shows as its text', async () => {
		await inTree({ 'docs/a.md': flagged }, async root => {
			const list: ListEntries = async directory => directory === join(root, 'docs') ? [{ name: Buffer.from([0x63, 0xff, ...Buffer.from('.md')]), type: file }]
				: readdirSync(directory, { encoding: 'buffer' }).map(name => ({ name, type: untyped }))
			const problems: string[] = []
			assert.deepStrictEqual(await selectFiles([root], new Set([join(root, 'docs', 'c\uFFFD.md')]), (_path, reason) => { problems.push(reason) }, list), [])
			assert.deepStrictEqual(problems, ['has a name that is not valid UTF-8: bytes 63 ff 2e 6d 64'])
		})
	})

	test('leaves a run without a file where it leaves out every file, and the run says so', () => {
		inTree(tree, root => {
			for (const paths of [['--exclude', '.'], ['--exclude', 'content', 'content'], ['--exclude', 'content', native('content/b.md'), native('content/drafts')]])
				assert.deepStrictEqual(checked(root, ...paths), { status: 0, stderr: NO_FILE, files: [] }, paths.join(' '))
		})
	})
})

describe('one file under two spellings', () => {
	// A file is known by its real path, so the spellings are one file where the system resolves them to one path, as
	// macOS and Windows do. A volume of Linux that knows no case resolves each in the case that it was typed in.
	const twoCases = inTree({ 'demo/SKILL.md': '' }, root => {
		let found
		try {
			found = realpathSync.native(join(root, 'DEMO', 'SKILL.MD'))
		} catch {
			return 'the file system of the temporary directory tells DEMO from demo'
		}
		return found === join(root, 'demo', 'SKILL.md') ? false : 'the file system of the temporary directory resolves a path in the case that it was typed in'
	})
	test('where the file system knows no case, the spellings of a file are one file, and a skill of the directory as it was typed', { skip: twoCases }, () => {
		inTree({ 'demo/SKILL.md': page('name: demo', 'description: Shows a skill. Use it when writing one.', 'v: 1.0') }, root => {
			const found = (...paths: string[]) => findingsOf(lima(root, 'check', '--format', 'json', ...paths)).map(finding => [finding.file, finding.ruleId])
			// Each check of the file has the first two findings. The name of the skill is that of its directory as the path
			// has it, so the directory DEMO has the third.
			const once = (file: string) => [[file, 'lint/float-spelling'], [file, 'skills/unknown-field']]
			const typed = (file: string) => [[file, 'lint/float-spelling'], [file, 'skills/name'], [file, 'skills/unknown-field']]
			assert.deepStrictEqual(found('demo'), once(native('demo/SKILL.md')))
			assert.deepStrictEqual(found(native('DEMO/SKILL.MD')), typed(native('DEMO/SKILL.MD')))
			// The file is one file, under the first of its names.
			assert.deepStrictEqual(found('demo', native('DEMO/SKILL.MD')), typed(native('DEMO/SKILL.MD')))
			assert.deepStrictEqual(found(native('DEMO/SKILL.MD'), 'demo'), typed(native('DEMO/SKILL.MD')))
			// A walk has the name of an entry from the file system, below the path as it was typed.
			assert.deepStrictEqual(found('DEMO', 'demo'), typed(native('DEMO/SKILL.md')))
			// From inside the directory, the name in the output can lose how the directory was typed. The skill is still
			// read by the path as it was typed.
			const inside = join(root, 'demo')
			const absolute = join(root, 'DEMO', 'SKILL.md')
			assert.deepStrictEqual(findingsOf(lima(inside, 'check', '--format', 'json', absolute)).map(finding => [finding.file, finding.ruleId]),
				typed(relative(inside, absolute)))
		})
	})

	// The paths of Windows, where the name from the working directory folds the case of the path that reached the file.
	test('two paths to a file that have one name select the same path, whatever the order of the arguments', () => {
		const path = 'C:\\work\\demo\\SKILL.md'
		const [lower, upper] = [path, 'C:\\work\\DEMO\\SKILL.md'].map(reached => ({ path, reached, name: nameFrom('C:\\work\\demo', reached, win32) }))
		assert.deepStrictEqual([lower.name, upper.name], ['SKILL.md', 'SKILL.md'])
		// The file is that of the first of the two paths by code units, which the Agent Skills profile reads.
		for (const files of [[lower, upper], [upper, lower]]) {
			const selection = eachFileOnce()
			for (const file of files) selection.add(file)
			assert.deepStrictEqual(selection.files(), [upper])
		}
	})
})

describe('a path that cannot be checked', () => {
	// Standard error has one line, for the path, with the reason in the words of the system.
	const oneLine = (stderr: string, start: string) => {
		assert.ok(stderr.startsWith(start) && stderr.indexOf('\n') === stderr.length - 1, stderr)
	}

	test('is reported once, by its path from the working directory, however a path of the command line spells it', { skip: noFileLink }, () => {
		inTree({ 'a.md': flagged }, root => {
			// A link to itself, which has no real path.
			symlinkSync('loop.md', join(root, 'loop.md'), 'file')
			const { status, files, stderr } = checked(root, `.${sep}loop.md`, 'loop.md', join(root, 'loop.md'), '.')
			assert.deepStrictEqual({ status, files }, { status: 2, files: ['a.md'] })
			oneLine(stderr, 'lima: loop.md: ')
		})
	})

	// `link` leads to other/dir, and loop.md and other/loop.md are links to themselves: link/../loop.md has no real path,
	// whether the system follows the link first or reads the path by its spelling.
	test('is named from the working directory where it has no .., and as it was typed where it has one', { skip: noFileLink || noDirectoryLink }, async () => {
		await inTree({}, async root => {
			mkdirSync(join(root, 'other', 'dir'), { recursive: true })
			symlinkSync(join(root, 'other', 'dir'), join(root, 'link'), 'junction')
			for (const directory of [root, join(root, 'other')]) symlinkSync('loop.md', join(directory, 'loop.md'), 'file')
			const typed = [root, 'link', '..', 'loop.md'].join(sep)
			const problems: string[] = []
			assert.deepStrictEqual(await selectFiles([typed, `${root}${sep}.${sep}loop.md`], nothingExcluded, path => { problems.push(path) }), [])
			assert.deepStrictEqual(problems, [typed, join(relative(process.cwd(), root), 'loop.md')])
		})
	})

	// A directory that may be listed and not searched. A user whom no mode restricts searches it all the same, and
	// Windows does not read a mode so.
	const searchable = inTree({ 'half/x.md': '' }, root => {
		const half = join(root, 'half')
		chmodSync(half, 0o400)
		try {
			return existsSync(join(half, 'x.md')) ? 'this user or system searches a directory whatever its mode' : false
		} finally {
			chmodSync(half, 0o700)
		}
	})
	test('is reported once where its real path and its walk both fail', { skip: searchable }, () => {
		inTree({ 'a.md': flagged, 'half/x.md': flagged }, root => {
			const half = join(root, 'half')
			chmodSync(half, 0o400)
			try {
				// The path of the command line has no real path, and the walk lists x.md and cannot open it.
				const { status, files, stderr } = checked(root, `.${sep}${native('half/x.md')}`, '.')
				assert.deepStrictEqual({ status, files }, { status: 2, files: ['a.md'] })
				oneLine(stderr, `lima: ${native('half/x.md')}: EACCES: `)
			} finally {
				chmodSync(half, 0o700)
			}
		})
	})
})

describe('a path that is not UTF-8', () => {
	// A letter and a byte that is no UTF-8 where it stands, then an extension.
	const named = (byte: number, extension: string) => Buffer.from([0x63, byte, ...Buffer.from(extension)])
	const at = (directory: string | Buffer, name: Buffer) => Buffer.concat([Buffer.from(directory), Buffer.from(sep), name])
	const bytesOf = (path: Buffer) => Array.from(path, byte => byte.toString(16).padStart(2, '0')).join(' ')
	// Only POSIX has a name as bytes, and a file system can refuse these all the same, as APFS does.
	const noSuchName = process.platform === 'win32' ? 'a name is bytes on POSIX only' : inTree({}, root => {
		try {
			writeFileSync(at(root, named(0xe9, '.md')), '')
		} catch (error) {
			return `this file system does not take a name that is not UTF-8 (${(error as NodeJS.ErrnoException).code})`
		}
		return readdirSync(root, { encoding: 'buffer' }).some(name => name.equals(named(0xe9, '.md'))) ? false
			: 'this file system keeps another name than the bytes that it was given'
	})

	test('is reported with the bytes of the name where the walk selects it, and the run is incomplete', { skip: noSuchName }, () => {
		inTree({ 'docs/a.md': flagged, 'docs/z.md': new Uint8Array([0x80]) }, root => {
			const docs = join(root, 'docs')
			// Four names that show as one path. They are said in the order of their bytes, whatever the directory lists first.
			for (const byte of [0xe9, 0x80, 0xff, 0xe8]) writeFileSync(at(docs, named(byte, '.md')), flagged)
			// A file that the walk does not select, and a directory that it would enter.
			writeFileSync(at(docs, named(0xe9, '.txt')), flagged)
			mkdirSync(at(docs, named(0xe9, '')))
			writeFileSync(at(at(docs, named(0xe9, '')), Buffer.from('page.md')), flagged)
			assert.deepStrictEqual(checked(root), { status: 2, files: [native('docs/a.md')], stderr: [
				`lima: ${native('docs/c\uFFFD')}: has a name that is not valid UTF-8: bytes 63 e9\n`,
				`lima: ${native('docs/c\uFFFD.md')}: has a name that is not valid UTF-8: bytes 63 80 2e 6d 64\n`,
				`lima: ${native('docs/c\uFFFD.md')}: has a name that is not valid UTF-8: bytes 63 e8 2e 6d 64\n`,
				`lima: ${native('docs/c\uFFFD.md')}: has a name that is not valid UTF-8: bytes 63 e9 2e 6d 64\n`,
				`lima: ${native('docs/c\uFFFD.md')}: has a name that is not valid UTF-8: bytes 63 ff 2e 6d 64\n`,
				`lima: ${native('docs/z.md')}: is not valid UTF-8\n`,
			].join('') })
		})
	})

	// The text of the byte FF is U+FFFD, which a file beside it has in its name. A link leads to the first of the two,
	// and the second is not checked in its place.
	const noLink = noSuchName || noFileLink || noDirectoryLink
	test('is reported with its bytes where a path of the command line leads to it, and no file of the same text is checked for it', { skip: noLink }, () => {
		inTree({ 'c\uFFFD.md': flagged, 'c\uFFFD/page.md': flagged }, root => {
			writeFileSync(at(root, named(0xff, '.md')), page('w: 2.50'))
			mkdirSync(at(root, named(0xff, '')))
			writeFileSync(at(at(root, named(0xff, '')), Buffer.from('page.md')), page('w: 2.50'))
			symlinkSync(named(0xff, '.md'), join(root, 'alias.md'), 'file')
			symlinkSync(at(root, named(0xff, '')), join(root, 'alias'), 'junction')
			const refused = (path: string, real: Buffer) => `lima: ${path}: leads to a path that is not valid UTF-8: bytes ${bytesOf(real)}\n`
			// A run that checks no file says so after what it could not check.
			assert.deepStrictEqual(checked(root, 'alias.md'), { status: 2, files: [], stderr: refused('alias.md', at(root, named(0xff, '.md'))) + NO_FILE })
			// The path is named from the working directory, however it was typed.
			assert.deepStrictEqual(checked(root, `.${sep}alias.md`, join(root, 'alias.md')),
				{ status: 2, files: [], stderr: refused('alias.md', at(root, named(0xff, '.md'))) + NO_FILE })
			assert.deepStrictEqual(checked(root, 'alias'), { status: 2, files: [], stderr: refused('alias', at(root, named(0xff, ''))) + NO_FILE })
			const below = native('alias/page.md')
			assert.deepStrictEqual(checked(root, below),
				{ status: 2, files: [], stderr: refused(below, at(at(root, named(0xff, '')), Buffer.from('page.md'))) + NO_FILE })
			// The file and the directory that have the text in their names are checked under their own names.
			assert.deepStrictEqual(checked(root, 'alias.md', 'c\uFFFD.md', 'c\uFFFD'), { status: 2, files: ['c\uFFFD.md', native('c\uFFFD/page.md')],
				stderr: refused('alias.md', at(root, named(0xff, '.md'))) })
		})
	})

	// The decision: a path that leads under an excluded directory is left out, whatever the name that it leads to.
	test('is left out where a path of the command line leads to it under an excluded directory', { skip: noLink }, () => {
		inTree({ 'a.md': flagged, 'drafts/page.md': flagged }, root => {
			writeFileSync(at(join(root, 'drafts'), named(0xff, '.md')), flagged)
			symlinkSync(at('drafts', named(0xff, '.md')), join(root, 'alias.md'), 'file')
			assert.strictEqual(checked(root, 'alias.md', 'a.md').status, 2)
			assert.deepStrictEqual(checked(root, '--exclude', 'drafts', 'alias.md', 'a.md'), { status: 0, stderr: '', files: ['a.md'] })
		})
	})

	// The real paths that a system gives for a name that is no text, as bytes and as UTF-16, of a file and of a file in
	// a directory of such a name. No file system needs to take such a name for this.
	test('is left out with a directory above it, and not by an excluded path that has its text', async () => {
		await inTree({ 'a.md': flagged }, async root => {
			const alias = join(root, 'alias.md')
			// A name that is longer in UTF-8 than in UTF-16: a path is under the directory by the bytes of both.
			const drafts = join(root, 'caf\u00E9')
			const below = Buffer.from(`${drafts}${sep}`)
			// The paths with a surrogate are not joined: Bun 1.4.5 writes U+FFFD for the surrogate where it joins a path.
			const targets: [Buffer | string, string][] = [
				[Buffer.concat([below, named(0xff, '.md')]), join(drafts, 'c\uFFFD.md')],
				[Buffer.concat([below, named(0xff, ''), Buffer.from(`${sep}page.md`)]), join(drafts, 'c\uFFFD')],
				[`${drafts}${sep}c\uD800.md`, join(drafts, 'c\uFFFD.md')],
				[`${drafts}${sep}c\uD800${sep}page.md`, join(drafts, 'c\uFFFD')],
			]
			for (const [target, itsText] of targets) {
				const realPath: RealPath = async path => path === alias ? target : realpathSync.native(path)
				const reported = async (...excluded: string[]) => {
					const problems: string[] = []
					assert.deepStrictEqual(await selectFiles([alias], new Set(excluded), (_path, reason) => { problems.push(reason) }, undefined, realPath), [])
					return problems.length
				}
				assert.strictEqual(await reported(), 1)
				assert.strictEqual(await reported(drafts), 0)
				assert.strictEqual(await reported(root), 0)
				// The path of that text is the path of another entry, and so is a directory beside it.
				assert.strictEqual(await reported(itsText, join(root, 'draft')), 1)
				// As an excluded path, the link leads to no path of text, and is known by its spelling alone.
				assert.deepStrictEqual(await excludedPaths([alias], realPath), { paths: new Set([alias]), missing: [] })
			}
		})
	})
})

describe('a file system that lists its entries without their types', () => {
	const tree = { 'docs/a.md': flagged, 'docs/sub/b.md': flagged, 'docs/notes.txt': flagged, 'docs/node_modules/c.md': flagged }
	const selected = async (root: string, list: ListEntries) => {
		const problems: string[][] = []
		const files = await selectFiles([root], nothingExcluded, (path, reason) => { problems.push([resolve(path), reason]) }, list)
		return { files: files.map(({ path }) => relative(root, path)), problems }
	}

	test('each entry is asked what it is, and one that cannot be asked is reported and left out, not its directory', async () => {
		await inTree(tree, async root => {
			if (!noFileLink) symlinkSync(join(root, 'docs', 'a.md'), join(root, 'docs', 'link.md'), 'file')
			// The entries of a directory without their types, and in docs one that is gone before it is asked.
			const list: ListEntries = async directory => {
				const names = readdirSync(directory, { encoding: 'buffer' })
				if (directory === join(root, 'docs')) names.push(Buffer.from('gone.md'))
				return names.map(name => ({ name, type: untyped }))
			}
			const { files, problems } = await selected(root, list)
			assert.deepStrictEqual(files, ['docs/a.md', 'docs/sub/b.md'].map(native))
			assert.deepStrictEqual(problems.map(([path]) => path), [join(root, 'docs', 'gone.md')])
			assert.match(problems[0][1], /^ENOENT: /)
		})
	})

	// Four names that show as one path, of which the directory lists the last first. No file system needs to take such
	// a name for this: the names are reported and never opened.
	test('names that are not UTF-8 and show as one path are said in the order of their bytes, whatever the directory lists first', async () => {
		await inTree({ 'docs/a.md': flagged }, async root => {
			const names = [[0xff], [0xe9, 0x80], [0xe9], [0x80]].map(bytes => Buffer.from([0x63, ...bytes, ...Buffer.from('.md')]))
			const list: ListEntries = async directory => directory === join(root, 'docs') ? names.map(name => ({ name, type: file }))
				: readdirSync(directory, { encoding: 'buffer' }).map(name => ({ name, type: untyped }))
			const problems: Problem[] = []
			assert.deepStrictEqual(await selectFiles([root], nothingExcluded, (path, reason, name) => { problems.push({ path, reason, name }) }, list), [])
			const shown = join(relative(process.cwd(), root), 'docs', 'c\uFFFD.md')
			assert.deepStrictEqual(problemLines(problems), ['63 80 2e 6d 64', '63 e9 2e 6d 64', '63 e9 80 2e 6d 64', '63 ff 2e 6d 64']
				.map(bytes => `${shown}: has a name that is not valid UTF-8: bytes ${bytes}`))
		})
	})

	test('an entry that the listing gives a type is not asked', async () => {
		await inTree(tree, async root => {
			// In docs, a file that is not there: asked, it would be reported.
			const list: ListEntries = async directory => directory === join(root, 'docs') ? [{ name: Buffer.from('gone.md'), type: file }]
				: readdirSync(directory, { encoding: 'buffer' }).map(name => ({ name, type: untyped }))
			assert.deepStrictEqual(await selected(root, list), { files: [native('docs/gone.md')], problems: [] })
		})
	})
})

describe('a name that is UTF-16, as Windows has it', () => {
	// A listing as Windows gives it: the names as strings. It gives no types here, so each entry is asked by its name.
	const listed = (path: string) => readdirSync(path).map(name => ({ name, type: untyped }))

	test('is text where it is well-formed, and is reported with its code units where a surrogate is alone', async () => {
		// A letter of Latin-1, a letter beyond it, and a character that UTF-16 writes as a pair of surrogates.
		await inTree({ 'docs/stra\u00DFe/pdf-\uFB01ll.md': flagged, 'docs/\u{1F600}.md': flagged }, async root => {
			// Names that no file system needs to take for this: they are reported and never opened. Two of them show as
			// one path. The file that the walk does not select is not reported.
			const list: ListEntries = async path => path !== join(root, 'docs') ? listed(path) : [
				{ name: '\uDC00.md', type: file }, ...listed(path), { name: '\uD800.md', type: file },
				{ name: 'x\uD83D', type: subdirectory }, { name: '\uD800.txt', type: file },
			]
			const problems: Problem[] = []
			const files = await selectFiles([root], nothingExcluded, (path, reason, name) => { problems.push({ path, reason, name }) }, list)
			assert.deepStrictEqual(files.map(({ path }) => relative(root, path)), ['docs/stra\u00DFe/pdf-\uFB01ll.md', 'docs/\u{1F600}.md'].map(native))
			const shown = (name: string) => join(relative(process.cwd(), root), 'docs', name)
			assert.deepStrictEqual(problemLines(problems), [
				`${shown('x\uFFFD')}: has a name that is not well-formed UTF-16: code units 0078 d83d`,
				`${shown('\uFFFD.md')}: has a name that is not well-formed UTF-16: code units d800 002e 006d 0064`,
				`${shown('\uFFFD.md')}: has a name that is not well-formed UTF-16: code units dc00 002e 006d 0064`,
			])
		})
	})

	// A runtime can write U+FFFD for the surrogate before the system sees the name, or before the test does. Bun 1.4.5
	// does so where it joins the parts of a path, so the path is put together here.
	const alone = (root: string) => `${root}${sep}\uD800.md`
	const noLoneSurrogate = process.platform !== 'win32' ? 'a name is UTF-16 on Windows only' : inTree({}, root => {
		try {
			writeFileSync(alone(root), '')
		} catch (error) {
			return `this system does not take a name with a lone surrogate (${(error as NodeJS.ErrnoException).code})`
		}
		return readdirSync(root).some(name => !name.isWellFormed()) ? false
			: 'this runtime makes or lists another name than one with a lone surrogate'
	})
	test('is reported where a directory holds a name with a lone surrogate, and the run is incomplete', { skip: noLoneSurrogate }, () => {
		inTree({ 'a.md': flagged }, root => {
			writeFileSync(alone(root), flagged)
			assert.deepStrictEqual(checked(root), { status: 2, files: ['a.md'],
				stderr: 'lima: \uFFFD.md: has a name that is not well-formed UTF-16: code units d800 002e 006d 0064\n' })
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
