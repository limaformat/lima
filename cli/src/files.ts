// Which files a run checks. An explicit file is checked whatever its extension, and a directory is walked for Markdown
// files, as yamllint selects its files. No pattern is expanded and no ignore file is read. An excluded path leaves out
// what its spelling names and what the system finds for it, with all that is under them.
import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import systemPath, { basename, dirname, join, resolve, sep, type PlatformPath } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { SKILL_FILE } from '../../js/tooling/front-matter-check.ts'
import { UsageError } from './arguments.ts'

export interface SelectedFile {
	/**
	 * The real path: where the file is, without a link on the way and in the spelling of the file system. For a
	 * hard link named directly, the final name is as typed.
	 */
	readonly path: string
	/**
	 * The absolute path as the arguments reach the file: a path of the command line as it was typed, and below it the
	 * names that a walk finds. The Agent Skills profile reads the name of the file and of its directory from it.
	 */
	readonly reached: string
	/** The path that the output names the file by: `reached` from the working directory. */
	readonly name: string
}

/** A path or a name as the system has it: bytes on POSIX, and on Windows UTF-16, which a string holds. */
export type SystemName = Buffer | string

/**
 * Says that an entry could not be checked, which leaves the run incomplete. `path` names the entry in the output. A
 * name that is not text shows there as a path that other such names can show as too: `name` is then the name as the
 * system has it.
 */
export type ReportProblem = (path: string, reason: string, name?: SystemName) => void

/**
 * The name of a file that a walk takes. Without the u flag, i folds the ASCII letters only. The pre-commit hook takes
 * the staged files of these names, by a pattern that Python reads (cli/pre-commit/.pre-commit-hooks.yaml).
 */
export const MARKDOWN = /\.(?:md|markdown|mdx)$/i
const PRUNED = new Set(['.git', 'node_modules'])

/** A path with `/` between its parts on every platform, as an annotation names a file and as the output is ordered. */
export const withSlashes = (path: string): string => sep === '/' ? path : path.replaceAll(sep, '/')

export const byCodeUnits = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

/** The order of the output: by the paths with `/`, by code units. */
export const inOutputOrder = (a: string, b: string): number => byCodeUnits(withSlashes(a), withSlashes(b))

/**
 * The order of the files and of the paths to one file: by name in the order of the output, then by the path that
 * reached it, by code units. Where the file system knows no case, two paths to one file can have one name: on Windows,
 * `..\DEMO\SKILL.md` and `SKILL.md` from `C:\work\demo`. The path that the Agent Skills profile reads is then the same
 * whatever the order of the arguments.
 */
const filesInOutputOrder = (a: SelectedFile, b: SelectedFile): number =>
	inOutputOrder(a.name, b.name) || byCodeUnits(a.reached, b.reached)

/**
 * The path that the output names an entry by: the path that reached it, from a working directory, or `.` for the
 * working directory itself. Where the file system knows no case, the name does not keep how the path was typed: on
 * Windows, `C:\work\DEMO\SKILL.md` is `SKILL.md` from `C:\work\demo`. A test gives the paths of another system.
 */
export const nameFrom = (workingDirectory: string, reached: string, { relative }: Pick<PlatformPath, 'relative'> = systemPath): string =>
	relative(workingDirectory, reached) || '.'

const fromWorkingDirectory = (reached: string): string => nameFrom(process.cwd(), reached)

export const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

// Only a path that is Unicode text is opened: the text of anything else would name another entry. Bytes are text where
// they are UTF-8, and UTF-16 is where it is well-formed, without a lone surrogate. A path that is not text is reported
// with what the system has for it and not checked, in two places: the real path of a path of the command line, and a
// name in a walk.
const isText = (name: SystemName): boolean =>
	typeof name === 'string' ? name.isWellFormed() : Buffer.from(name.toString('utf8'), 'utf8').equals(name)
/** A name as text. Where the name is not text, U+FFFD stands for each part of it that is none. */
const textOf = (name: SystemName): string => typeof name === 'string' ? name.toWellFormed() : name.toString('utf8')
const inHex = (units: Iterable<number>, digits: number): string =>
	Array.from(units, unit => unit.toString(16).padStart(digits, '0')).join(' ')
const notText = (what: string, name: SystemName): string => typeof name === 'string'
	? `${what} that is not well-formed UTF-16: code units ${inHex(name.split('').map(unit => unit.charCodeAt(0)), 4)}`
	: `${what} that is not valid UTF-8: bytes ${inHex(name, 2)}`

// On Windows a name is read as a string, never as bytes: a name has no bytes there, and the ones that a runtime makes
// of it need not be UTF-8.
const WINDOWS = process.platform === 'win32'

/**
 * How the system resolves a path to the real one: fs.realpath.native, whose answer is where the entry is. A test gives
 * a system that refuses a path, one that keeps the case of a path as it was typed, and one that takes a separator at
 * the end of a file's path, as Windows does.
 */
export type RealPath = (path: string) => Promise<SystemName>
const realPathOf: RealPath = path => WINDOWS ? realpath(path) : realpath(path, { encoding: 'buffer' })

/**
 * Native realpath can return another hard link to a file. Resolve its directory and keep the name that was typed.
 * lstat follows the links in the directory part only, so a final symbolic link still takes native realpath.
 */
async function argumentRealPath(path: string, realPath: RealPath): Promise<SystemName> {
	let entry
	try {
		entry = await lstat(path)
	} catch (error) {
		// Keep the native diagnostic for a refused path. If native lookup succeeds, report any lstat error other
		// than a missing entry.
		const native = await realPath(path)
		const { code } = error as NodeJS.ErrnoException
		if (code === 'ENOENT' || code === 'ENOTDIR') return native
		throw error
	}
	if (!entry.isFile() || entry.nlink <= 1) return realPath(path)
	// Windows looks up the spelling with '..' reduced. On POSIX a link before '..' must still reach the system.
	const lookup = WINDOWS ? resolve(path) : path
	const parent = await realPath(dirname(lookup))
	const endsWithSeparator = typeof parent === 'string' ? parent.endsWith(sep) : parent.at(-1) === sep.charCodeAt(0)
	const tail = (endsWithSeparator ? '' : sep) + basename(lookup)
	return typeof parent === 'string' ? parent + tail : Buffer.concat([parent, Buffer.from(tail)])
}

/** What a listing says an entry is. */
type EntryType = Pick<Dirent, 'isBlockDevice' | 'isCharacterDevice' | 'isDirectory' | 'isFIFO' | 'isFile' | 'isSocket' | 'isSymbolicLink'>

/** An entry as a directory lists it: its name as the system has it, and its type. */
export interface ListedEntry {
	readonly name: SystemName
	readonly type: EntryType
}

/**
 * How the entries of a directory are listed. A test lists them as a file system without types does, and as Windows
 * does.
 */
export type ListEntries = (directory: string) => Promise<ListedEntry[]>

// The bytes of the names on POSIX: Node gives them as buffers. Bun 1.4.5 gives no types with buffers, and with latin1
// it gives each byte of a name as one character.
const listEntries: ListEntries = async directory => {
	if (WINDOWS) return (await readdir(directory, { withFileTypes: true })).map(entry => ({ name: entry.name, type: entry }))
	if (process.versions.bun === undefined)
		return (await readdir(directory, { withFileTypes: true, encoding: 'buffer' })).map(entry => ({ name: entry.name, type: entry }))
	return (await readdir(directory, { withFileTypes: true, encoding: 'latin1' })).map(entry => ({ name: Buffer.from(entry.name, 'latin1'), type: entry }))
}

/**
 * What an entry is: a directory, a file, or neither, as a symbolic link or a junction is. Where the file system lists
 * an entry without a type, the entry is asked itself, and lstat follows no link either.
 */
async function kindOf(directory: string, { name, type }: ListedEntry): Promise<'directory' | 'file' | 'other'> {
	const typed = type.isDirectory() || type.isFile() || type.isSymbolicLink() || type.isBlockDevice()
		|| type.isCharacterDevice() || type.isFIFO() || type.isSocket()
	const entry = typed ? type
		: await lstat(typeof name === 'string' ? join(directory, name) : Buffer.concat([Buffer.from(directory + sep), name]))
	return entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
}

/** Whether a path begins with a text, in what the system has for the path: bytes, or UTF-16. */
const startsWith = (path: SystemName, start: string): boolean =>
	typeof path === 'string' ? path.startsWith(start) : path.subarray(0, Buffer.byteLength(start)).equals(Buffer.from(start))

/**
 * Whether a path is left out: it is an excluded path or lies under one, by whole parts of the path, so that
 * `content/drafts` does not leave out `content/drafts-old`. The path is a spelling or a real path, as an excluded path
 * is. A path that is not text is no excluded path, whatever its text, and lies under one all the same. Paths are
 * compared and nothing else of an entry is. A test gives the paths of another system.
 */
export function isExcluded(path: SystemName, excluded: ReadonlySet<string>,
	{ sep }: Pick<PlatformPath, 'sep'> = systemPath): boolean {
	if (isText(path) && excluded.has(textOf(path))) return true
	// A root ends with its separator, and no other path does.
	for (const above of excluded) if (startsWith(path, above.endsWith(sep) ? above : `${above}${sep}`)) return true
	return false
}

/**
 * Select the Markdown files below a directory that is not excluded. It is read by its real path, and its entries are
 * reached by the path that reached it. A link is passed by: the walk ends, and it stays in the tree that a path names.
 */
async function walk(directory: string, reached: string, select: (path: string, reached: string) => void,
	problem: ReportProblem, list: ListEntries, excluded: ReadonlySet<string>): Promise<void> {
	let entries
	try {
		entries = await list(directory)
	} catch (error) {
		problem(fromWorkingDirectory(reached), reasonOf(error))
		return
	}
	for (const entry of entries) {
		// The text of a name that is not text names no entry: it shows which one is meant, beside what the system has.
		const text = textOf(entry.name)
		// Neither a directory of such a name is checked nor a file of it.
		if (PRUNED.has(text)) continue
		// The directory is not excluded, so an entry of it is left out only where it is an excluded path itself, by
		// either of the paths that the walk has for it: where it is, and how it was reached. It is passed by before it
		// is asked what it is, and an excluded directory is never read. A name that is not text is no excluded path,
		// whatever its text.
		if (isText(entry.name) && (excluded.has(join(directory, text)) || excluded.has(join(reached, text)))) continue
		let kind
		try {
			kind = await kindOf(directory, entry)
		} catch (error) {
			// An entry that cannot be asked is left out, and the others of its directory are checked.
			problem(fromWorkingDirectory(join(reached, text)), reasonOf(error))
			continue
		}
		if (kind === 'other' || kind === 'file' && !MARKDOWN.test(text)) continue
		if (!isText(entry.name)) problem(fromWorkingDirectory(join(reached, text)), notText('has a name', entry.name), entry.name)
		else if (kind === 'directory') await walk(join(directory, text), join(reached, text), select, problem, list, excluded)
		else select(join(directory, text), join(reached, text))
	}
}

/**
 * The absolute path by which a path of the command line reaches its entry: the path as it was typed, without `.` and
 * `..`. Where a `..` follows a link, the spelling leads elsewhere than the system does, and the entry is reached by
 * where it is.
 */
async function reachedBy(argument: string, real: SystemName, realPath: RealPath): Promise<string> {
	const spelled = resolve(argument)
	const sameEntry = await argumentRealPath(spelled, realPath).then(found => isDeepStrictEqual(found, real), () => false)
	return sameEntry ? spelled : textOf(real)
}

/**
 * The entry that a path of the command line names, a path to check or an excluded one: its real path, which is Unicode
 * text, and what it is. A path to check is `excluded` where its real path is an excluded path or lies under one.
 * Without an entry, the path names `nothing`, or it could not be resolved and is `reported` as a problem.
 */
async function entryOf(argument: string, excluded: ReadonlySet<string>, problem: ReportProblem,
	realPath: RealPath): Promise<{ real: SystemName, entry: Stats } | 'excluded' | 'nothing' | 'reported'> {
	// A path that cannot be checked is named from the working directory, as a walk names what it finds. Where a `..`
	// follows a link, the spelling leads elsewhere than the system does, so a path with a `..` is named as it was typed.
	const name = withSlashes(argument).split('/').includes('..') ? argument : fromWorkingDirectory(resolve(argument))
	let real, entry
	try {
		// The path goes to the system as it was typed, which resolves its `..`, a separator at its end and its links.
		real = await argumentRealPath(argument, realPath)
		// Only a path that is text is asked what it is.
		if (isText(real)) entry = await stat(textOf(real))
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException
		if (code === 'ENOENT' || code === 'ENOTDIR') return 'nothing'
		problem(name, reasonOf(error))
		return 'reported'
	}
	// A separator at the end asks for a directory. POSIX refuses another entry itself. On Windows, Node resolves a
	// path by its spelling before the system sees it (path.toNamespacedPath), and the separator with it. This comes
	// before the excluded paths: a path names nothing with an excluded path as without one.
	if ((argument.endsWith(sep) || argument.endsWith('/')) && entry !== undefined && !entry.isDirectory()) return 'nothing'
	// Where the path ends decides, whatever the name that it ends at: a link into an excluded directory brings
	// nothing back.
	if (isExcluded(real, excluded)) return 'excluded'
	if (entry === undefined) {
		problem(name, notText('leads to a path', real))
		return 'reported'
	}
	return { real, entry }
}

/** What a run leaves out. */
export interface Excluded {
	/**
	 * The excluded paths, each in two ways: its spelling, absolute from the working directory and without `.` and `..`,
	 * and its real path where the system resolves it. A path of the command line and an entry of a walk are compared
	 * with both.
	 */
	readonly paths: ReadonlySet<string>
	/** The excluded paths that name nothing, each once and as it was typed. Nothing is left out for them. */
	readonly missing: readonly string[]
}

/**
 * What the excluded paths of a command line leave out. A path is literal, and the system resolves it as it resolves a
 * path to check. One that names nothing leaves the run as it is, so that a directory that is gone breaks no run. One
 * that the system refuses for another reason, as macOS refuses a directory that may not be read, or that leads to a
 * path that is not text, is no problem of the run: it is known by its spelling alone.
 */
export async function excludedPaths(exclude: readonly string[], realPath: RealPath = realPathOf): Promise<Excluded> {
	const paths = new Set<string>()
	const missing = new Set<string>()
	for (const path of exclude) {
		const named = await entryOf(path, new Set(), () => {}, realPath)
		if (named === 'nothing') {
			missing.add(path)
			continue
		}
		paths.add(resolve(path))
		if (typeof named !== 'string') paths.add(textOf(named.real))
	}
	return { paths, missing: [...missing] }
}

/**
 * The files that the paths of a command line select, each once, in the order of the output, without what these
 * excluded paths leave out. A path that names nothing is a usage error. Any other path that cannot be checked is
 * reported as a problem.
 */
export async function selectFiles(paths: readonly string[], excluded: ReadonlySet<string>, problem: ReportProblem,
	list: ListEntries = listEntries, realPath: RealPath = realPathOf): Promise<(SelectedFile & { hasSkillName: boolean })[]> {
	const nothing = (argument: string) => new UsageError(`${JSON.stringify(argument)} names no file or directory. ` +
		'A path is a file or a directory, and a directory is walked recursively: no pattern is expanded')
	// Every path is found before a directory is read, so that a usage error is all that such a run says.
	const found = []
	for (const argument of paths) {
		// A path that is excluded is left out and not said, a file as a directory: a hook names every file of a commit,
		// and a line for each would be noise. Its spelling is looked at first, and the system is asked nothing for a
		// path that it leaves out, as a walk asks for nothing in an excluded directory.
		if (isExcluded(resolve(argument), excluded)) continue
		const named = await entryOf(argument, excluded, problem, realPath)
		if (named === 'nothing') throw nothing(argument)
		if (named === 'excluded' || named === 'reported') continue
		found.push({ real: textOf(named.real), entry: named.entry, reached: await reachedBy(argument, named.real, realPath) })
	}

	const selection = eachFileOnce()
	// The reporting path can win over a different name that identifies the file as a skill.
	const skillPaths = new Set<string>()
	const select = (path: string, reached: string) => {
		if (SKILL_FILE.test(basename(reached)) || SKILL_FILE.test(basename(path))) skillPaths.add(path)
		selection.add({ path, reached, name: fromWorkingDirectory(reached) })
	}
	for (const { real, entry, reached } of found) {
		if (entry.isDirectory()) await walk(real, reached, select, problem, list, excluded)
		else if (entry.isFile()) select(real, reached)
		else problem(fromWorkingDirectory(reached), 'is neither a file nor a directory')
	}
	return selection.files().map(file => ({ ...file, hasSkillName: skillPaths.has(file.path) }))
}

/**
 * Each file once, in the order of the output. A file that several paths reach is the file of the path that is the
 * first in that order, whatever the order of the arguments: a link and what it leads to, or two spellings where the
 * file system knows no case. A file is chosen as it is added, so that the paths that reach it are not all held. A test
 * gives the paths of another system.
 */
export function eachFileOnce(): { add: (file: SelectedFile) => void, files: () => SelectedFile[] } {
	const selected = new Map<string, SelectedFile>()
	return {
		add: file => {
			const known = selected.get(file.path)
			if (known === undefined || filesInOutputOrder(file, known) < 0) selected.set(file.path, file)
		},
		files: () => [...selected.values()].sort(filesInOutputOrder),
	}
}
