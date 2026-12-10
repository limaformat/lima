import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, parse, relative, resolve, sep, win32 } from 'node:path'
import { eachFileOnce, nameFrom, selectFiles, type ListEntries } from '../src/files.ts'
import { problemLines, type Problem } from '../src/lima.ts'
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
			assert.deepStrictEqual(await selectFiles([typed, `${root}${sep}.${sep}loop.md`], path => { problems.push(path) }), [])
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
			assert.deepStrictEqual(checked(root, 'alias.md'), { status: 2, files: [], stderr: refused('alias.md', at(root, named(0xff, '.md'))) })
			// The path is named from the working directory, however it was typed.
			assert.deepStrictEqual(checked(root, `.${sep}alias.md`, join(root, 'alias.md')),
				{ status: 2, files: [], stderr: refused('alias.md', at(root, named(0xff, '.md'))) })
			assert.deepStrictEqual(checked(root, 'alias'), { status: 2, files: [], stderr: refused('alias', at(root, named(0xff, ''))) })
			const below = native('alias/page.md')
			assert.deepStrictEqual(checked(root, below),
				{ status: 2, files: [], stderr: refused(below, at(at(root, named(0xff, '')), Buffer.from('page.md'))) })
			// The file and the directory that have the text in their names are checked under their own names.
			assert.deepStrictEqual(checked(root, 'alias.md', 'c\uFFFD.md', 'c\uFFFD'), { status: 2, files: ['c\uFFFD.md', native('c\uFFFD/page.md')],
				stderr: refused('alias.md', at(root, named(0xff, '.md'))) })
		})
	})
})

describe('a file system that lists its entries without their types', () => {
	const tree = { 'docs/a.md': flagged, 'docs/sub/b.md': flagged, 'docs/notes.txt': flagged, 'docs/node_modules/c.md': flagged }
	const selected = async (root: string, list: ListEntries) => {
		const problems: string[][] = []
		const files = await selectFiles([root], (path, reason) => { problems.push([resolve(path), reason]) }, list)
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
			assert.deepStrictEqual(await selectFiles([root], (path, reason, name) => { problems.push({ path, reason, name }) }, list), [])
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
			const files = await selectFiles([root], (path, reason, name) => { problems.push({ path, reason, name }) }, list)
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
